import * as fs from "fs";
import * as path from "path";
import { ApiObject, ChartProps } from "cdk8s";
import { Construct, IConstruct } from "constructs";
import { Chart } from "./app";
import { KubeObject, readYamlObjects, walkFiles } from "./files";

// The Flux of a cluster deploying the synthesized manifests of an environment: a
// GitRepository and one Kustomization per app directory, layered so that what a directory
// needs is ready before it is applied:
//   <dir>-crds    the CRDs of an app                    (no dependency, never pruned)
//   namespaces    the Namespaces                        (when an app has this dir)
//   secrets       the sops-encrypted Secrets            (after namespaces)
//   <dir>         an app                                (after namespaces, its CRDs, its dependsOn,
//                                                          the apps whose CRDs it uses, secrets if
//                                                          it uses one of them)
// All of them wait for their resources to be ready (wait: true), so a dependent app starts
// only once, e.g., the cert-manager webhook answers.

// An app directory of the environment, as Flux deploys it
export interface FluxApp {
  // Directory in the environment, also the name of its Kustomization
  readonly dir: string;
  // Kustomizations that must be ready first: other app dirs, <dir>-crds, "secrets"
  readonly dependsOn?: readonly string[];
  // Whether the synth produced a <dir>-crds/ directory (see fluxApps)
  readonly hasCrds?: boolean;
  // Whether its objects use a Secret of secretsPath (see fluxApps): it then depends on
  // "secrets", declared or not
  readonly usesSecrets?: boolean;
  // The apps whose CRDs its custom resources are of (see fluxApps): it then depends on them,
  // declared or not (their CRDs, and their operator, whose webhook validates the resources)
  readonly usesCrdsOf?: readonly string[];
  // Whether Flux deletes the resources removed from the directory (default true): false
  // for what must never be deleted by a mistake (the CNI, Flux itself, the Namespaces)
  readonly prune?: boolean;
  // How long Flux waits for the resources to be ready (default DEFAULT_TIMEOUT), e.g.
  // longer for a DaemonSet rolled out node by node
  readonly timeout?: string;
  // How Flux tells whether a custom resource of the directory is ready, for the kinds whose
  // conditions kstatus does not read (it reads Reconciling and Stalled only): without, it is
  // ready once applied. E.g. the Cluster of Cluster API and its condition Available, see
  // conditionHealthCheck
  readonly healthCheckExprs?: readonly HealthCheckExpr[];
}

// A health check of Flux in CEL (healthCheckExprs of a Kustomization) for the objects of a kind:
// the expressions read the object (status.conditions...). Flux tries inProgress, then failed,
// then current: none true, the object is in progress until the timeout
export interface HealthCheckExpr {
  readonly apiVersion: string;
  readonly kind: string;
  readonly current: string;
  readonly inProgress?: string;
  readonly failed?: string;
}

// The objects of a kind ready when their condition (e.g. Available) is True. A status without
// conditions yet is in progress (has(), else the expression fails); an object without status
// at all fails the expression, which Flux reads as unknown: it waits as well
export function conditionHealthCheck(
  apiVersion: string,
  kind: string,
  condition: string
): HealthCheckExpr {
  return {
    apiVersion,
    kind,
    current: `has(status.conditions) && status.conditions.exists(c, c.type == '${condition}' && c.status == 'True')`
  };
}

// What the Flux of the cluster follows: a branch (every merge is deployed), the highest
// version tag matching a semver range, or a fixed tag
export type GitRef =
  { readonly branch: string } | { readonly semver: string } | { readonly tag: string };

// Where the Kustomizations take the repository from:
// - a GitRepository of this chart (`name`), checked out on distPath and secretsPath only, and
//   a root Kustomization of the same name applying fluxDir (this chart, itself included);
// - or an existing GitRepository (`existingSource`), e.g. the flux-system of `flux
//   bootstrap`: no GitRepository nor root here, the Kustomization of that bootstrap applies
//   the directory of this chart.
export type FluxSource =
  | {
      readonly name: string;
      // The git repository, and the Secret of its credentials (in `namespace`)
      readonly url: string;
      readonly ref: GitRef;
      readonly secretRef?: string;
      // Directory of this chart in distPath: what the root Kustomization applies
      readonly fluxDir: string;
    }
  | { readonly existingSource: string };

// ChartProps: `namespace` is the one of the objects of this chart (flux-system by default)
export type FluxKustomizationsProps = FluxSource &
  ChartProps & {
    readonly namespace?: string;
    // Paths in the repository: the synthesized manifests of the environment
    // (cdk8s-dist/prod) and its sops-encrypted Secrets (cdk8s-secrets/prod, optional)
    readonly distPath: string;
    readonly secretsPath?: string;
    readonly apps: readonly FluxApp[];
    // The app every other one depends on (its Namespaces), if present
    readonly namespacesDir?: string;
    // The Secret holding the age private key decrypting secretsPath (in `namespace`, created
    // by hand: never committed)
    readonly sopsSecret?: string;
  };

// Kustomization of secretsPath
export const SECRETS_KUSTOMIZATION = "secrets";
export const DEFAULT_TIMEOUT = "5m0s";
const SOURCE_INTERVAL = "1m0s";
const INTERVAL = "30m0s";
const RETRY_INTERVAL = "1m0s";

const KUSTOMIZATION = { apiVersion: "kustomize.toolkit.fluxcd.io/v1", kind: "Kustomization" };

// The Secrets of an environment, for fluxApps
export interface FluxSecrets {
  // The local directory of its encrypted Secrets, e.g. ../cdk8s-secrets/prod
  readonly secretsDir: string;
  // The Secrets the apps use that nothing of the repository creates: an operator, by hand
  // ("<namespace>/<name>")
  readonly externalSecrets?: readonly string[];
}

// The apps, with hasCrds from the synthesized manifests of the environment (distDir: the
// local directory, e.g. ../cdk8s-dist/prod): to call once the apps are synthesized. With
// `secrets`, also usesSecrets: whether the objects of the app use a Secret of secretsDir (no
// key needed, their names are not encrypted). And it fails if they use a Secret that nothing
// creates: neither secretsDir, nor a Secret or a Certificate (its secretName) of distDir, nor
// externalSecrets. The references marked optional are not checked.
export function fluxApps(
  distDir: string,
  apps: readonly FluxApp[],
  secrets?: FluxSecrets
): FluxApp[] {
  // the app deploying the CRD of each kind (<group>/<kind>)
  const crdApps = new Map(
    apps.flatMap((a) =>
      manifestsIn(path.join(distDir, `${a.dir}-crds`))
        .filter((o) => o?.kind === "CustomResourceDefinition")
        .map((o) => {
          const spec = o.spec as { group?: string; names?: { kind?: string } } | undefined;
          return [`${spec?.group}/${spec?.names?.kind}`, a.dir] as const;
        })
    )
  );
  const withCrds = apps.map((a) => {
    const usesCrdsOf = [
      ...new Set(
        manifestsIn(path.join(distDir, a.dir))
          .map((o) => crdApps.get(`${groupOf(o?.apiVersion)}/${o?.kind}`))
          .filter((dir): dir is string => dir !== undefined && dir !== a.dir)
      )
    ].sort();
    return {
      ...a,
      hasCrds: fs.existsSync(path.join(distDir, `${a.dir}-crds`)),
      ...(usesCrdsOf.length > 0 && { usesCrdsOf })
    };
  });
  if (secrets === undefined) {
    return withCrds;
  }
  const external = secrets.externalSecrets ?? [];
  for (const e of external) {
    if (!/^[^/\s]+\/[^/\s]+$/.test(e)) {
      throw new Error(`externalSecrets: "${e}" is not "<namespace>/<name>"`);
    }
  }
  const sops = secretsOf(manifestsIn(secrets.secretsDir));
  // the objects of every directory of the environment (an app of the list or not), its CRDs
  // apart: they create no Secret
  const objects = new Map(
    (fs.existsSync(distDir) ? fs.readdirSync(distDir, { withFileTypes: true }) : [])
      .filter((e) => e.isDirectory() && !e.name.endsWith("-crds"))
      .map((e) => [e.name, manifestsIn(path.join(distDir, e.name))])
  );
  const created = new Set([...sops, ...createdSecrets([...objects.values()].flat()), ...external]);
  const missing = withCrds.flatMap((a) =>
    secretUses(objects.get(a.dir) ?? [])
      .filter((u) => !u.optional && !created.has(u.secret))
      .map((u) => `  ${a.dir}: ${u.object} uses ${u.secret}`)
  );
  if (missing.length > 0) {
    throw new Error(
      [
        `Secrets used that nothing creates (neither ${secrets.secretsDir}, nor a Secret or a ` +
          `Certificate of ${distDir}, nor externalSecrets):`,
        ...new Set(missing),
        "Removed (secrets remove) or misspelled: fix the code using it. Created by an operator " +
          'or by hand: add it to externalSecrets ("<namespace>/<name>")'
      ].join("\n")
    );
  }
  return withCrds.map((a) => ({
    ...a,
    usesSecrets: secretUses(objects.get(a.dir) ?? []).some((u) => sops.has(u.secret))
  }));
}

// "cert-manager.io/v1" -> "cert-manager.io", "v1" (the core group) -> ""
const groupOf = (apiVersion: unknown): string =>
  typeof apiVersion === "string" && apiVersion.includes("/") ? apiVersion.split("/")[0] : "";

// The objects of the manifests of `dir`, none if it does not exist (an environment without
// Secrets yet)
const manifestsIn = (dir: string): KubeObject[] =>
  walkFiles(dir, { ext: ".yaml" }).flatMap(readYamlObjects);

// A Secret, as "<namespace>/<name>"
const secretKey = (namespace: unknown, name: string): string =>
  `${typeof namespace === "string" ? namespace : "default"}/${name}`;

// The Secrets among `objects`
export function secretsOf(objects: readonly KubeObject[]): Set<string> {
  return new Set(
    objects.flatMap((o) =>
      o.kind === "Secret" && o.metadata?.name !== undefined
        ? [secretKey(o.metadata.namespace, o.metadata.name)]
        : []
    )
  );
}

// The Secrets `objects` create: the Secrets among them, and the ones of their Certificates
// (cert-manager writes the certificate in its secretName)
function createdSecrets(objects: readonly KubeObject[]): Set<string> {
  const certificates = objects.flatMap((o) => {
    const name = at(o, "spec", "secretName");
    return o.kind === "Certificate" &&
      o.apiVersion.startsWith("cert-manager.io/") &&
      typeof name === "string"
      ? [secretKey(o.metadata?.namespace, name)]
      : [];
  });
  return new Set([...secretsOf(objects), ...certificates]);
}

type Fields = Record<string, unknown>;
const isFields = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const list = (v: unknown): Fields[] => (Array.isArray(v) ? v.filter(isFields) : []);
const at = (v: unknown, ...keys: string[]): unknown =>
  keys.reduce<unknown>((o, k) => (isFields(o) ? o[k] : undefined), v);

// A reference to a Secret: its name, and whether the pod starts without it (optional: true)
interface Reference {
  readonly name: unknown;
  readonly optional: boolean;
}
const reference = (ref: unknown, nameKey = "name"): Reference => ({
  name: at(ref, nameKey),
  optional: at(ref, "optional") === true
});

// The Secrets a pod spec uses: to pull its images, in the env of its containers, as volumes
function podSpecSecrets(spec: Fields): Reference[] {
  const containers = ["initContainers", "containers", "ephemeralContainers"].flatMap((k) =>
    list(spec[k])
  );
  return [
    ...list(spec.imagePullSecrets).map((s) => reference(s)),
    ...containers.flatMap((c) =>
      list(c.env).map((e) => reference(at(e, "valueFrom", "secretKeyRef")))
    ),
    ...containers.flatMap((c) => list(c.envFrom).map((e) => reference(e.secretRef))),
    ...list(spec.volumes).flatMap((v) => [
      reference(v.secret, "secretName"),
      ...list(at(v, "projected", "sources")).map((s) => reference(s.secret))
    ])
  ];
}

// The pod specs in `v`, at any depth: the one of a Pod, the template of a Deployment, of the
// Job of a CronJob, of a custom resource...
function podSpecs(v: unknown): Fields[] {
  if (Array.isArray(v)) {
    return v.flatMap(podSpecs);
  }
  if (!isFields(v)) {
    return [];
  }
  return [...(Array.isArray(v.containers) ? [v] : []), ...Object.values(v).flatMap(podSpecs)];
}

// A Secret (see secretKey) an object uses, in its namespace
export interface SecretUse {
  readonly secret: string;
  // "<kind> <namespace>/<name>"
  readonly object: string;
  readonly optional: boolean;
}

// The Secrets `objects` use: their pods, and the ServiceAccounts (the pull Secrets of their
// pods)
export function secretUses(objects: readonly KubeObject[]): SecretUse[] {
  return objects.flatMap((o) => {
    const namespace = o.metadata?.namespace;
    const object = `${o.kind} ${secretKey(namespace, o.metadata?.name ?? "")}`;
    const references =
      o.kind === "ServiceAccount"
        ? [...list(o.imagePullSecrets), ...list(o.secrets)].map((s) => reference(s))
        : podSpecs(o).flatMap(podSpecSecrets);
    return references.flatMap(({ name, optional }) =>
      typeof name === "string" ? [{ secret: secretKey(namespace, name), object, optional }] : []
    );
  });
}

// A Kustomization of an app directory (or of the secrets), the rest of its spec the same for all
interface ChildKustomization {
  // in the repository
  readonly path: string;
  readonly dependsOn?: readonly string[];
  readonly prune: boolean;
  // default DEFAULT_TIMEOUT
  readonly timeout?: string;
  // more fields of its spec (healthCheckExprs, decryption)
  readonly spec?: Record<string, unknown>;
}

export class FluxKustomizations extends Chart {
  // the GitRepository and the root Kustomization, undefined with an existingSource
  public readonly gitRepository?: ApiObject;
  public readonly rootKustomization?: ApiObject;
  // the Kustomizations of the apps (<dir>, <dir>-crds) and of the secrets, by name
  public readonly kustomizations: ReadonlyMap<string, ApiObject>;

  constructor(scope: Construct, id: string, props: FluxKustomizationsProps) {
    super(scope, id, props);

    const namespace = props.namespace ?? "flux-system";
    const namespacesDir = props.namespacesDir ?? "namespaces";
    const sourceName = "existingSource" in props ? props.existingSource : props.name;
    const sourceRef = { kind: "GitRepository", name: sourceName };
    const repoPath = (p: string): string => `./${path.posix.normalize(p)}`;

    if (!("existingSource" in props)) {
      this.gitRepository = new ApiObject(this, `${id}-gitrepo`, {
        apiVersion: "source.toolkit.fluxcd.io/v1",
        kind: "GitRepository",
        metadata: {
          name: sourceName,
          namespace,
          annotations: { [FLUX_PRUNE_ANNOTATION]: "disabled" }
        },
        spec: {
          sparseCheckout: [props.distPath, ...(props.secretsPath ? [props.secretsPath] : [])],
          interval: SOURCE_INTERVAL,
          ref: props.ref,
          secretRef: props.secretRef ? { name: props.secretRef } : undefined,
          url: props.url
        }
      });

      // Root: applies the directory of this chart, i.e. the GitRepository, itself and the
      // children below. Pruned: removing an app deletes its Kustomization, hence its
      // resources (except those never pruned: CRDs, the apps with prune false).
      // The root and its GitRepository are never pruned: a commit removing them (a revert, a
      // move) would make the root delete itself, and with it every Kustomization of its
      // inventory and their resources. Deleted by hand (kubectl delete, a mistake), the root
      // orphans its inventory (deletionPolicy Orphan): the apps stay and keep reconciling,
      // applying the root again takes them back. Deleting them is done by hand.
      this.rootKustomization = new ApiObject(this, `${id}-kustomize`, {
        ...KUSTOMIZATION,
        metadata: {
          name: sourceName,
          namespace,
          annotations: { [FLUX_PRUNE_ANNOTATION]: "disabled" }
        },
        spec: {
          interval: INTERVAL,
          path: repoPath(`${props.distPath}/${props.fluxDir}`),
          prune: true,
          deletionPolicy: "Orphan",
          sourceRef
        }
      });
    }

    const hasNamespaces = props.apps.some((a) => a.dir === namespacesDir);
    const known = new Set([
      ...(props.secretsPath ? [SECRETS_KUSTOMIZATION] : []),
      ...props.apps.flatMap((a) => (a.hasCrds ? [a.dir, `${a.dir}-crds`] : [a.dir]))
    ]);
    const kustomizations = new Map<string, ApiObject>();
    const dependencies = new Map<string, readonly string[]>();
    const child = (name: string, c: ChildKustomization) => {
      const dependsOn = c.dependsOn ?? [];
      dependencies.set(name, dependsOn);
      for (const dep of dependsOn) {
        if (!known.has(dep)) {
          throw new Error(`Kustomization ${name}: unknown dependsOn "${dep}"`);
        }
      }
      const kustomization = new ApiObject(this, `${id}-${name}`, {
        ...KUSTOMIZATION,
        metadata: { name, namespace },
        spec: {
          interval: INTERVAL,
          retryInterval: RETRY_INTERVAL,
          timeout: c.timeout ?? DEFAULT_TIMEOUT,
          path: repoPath(c.path),
          prune: c.prune,
          wait: true,
          dependsOn: dependsOn.length > 0 ? dependsOn.map((n) => ({ name: n })) : undefined,
          sourceRef,
          ...c.spec
        }
      });
      kustomizations.set(name, kustomization);
    };

    for (const app of props.apps) {
      const appPath = `${props.distPath}/${app.dir}`;
      if (app.hasCrds) {
        // never pruned: deleting a CRD deletes every resource of its kind
        child(`${app.dir}-crds`, { path: `${appPath}-crds`, prune: false });
      }
      child(app.dir, {
        path: appPath,
        dependsOn: [
          ...(hasNamespaces && app.dir !== namespacesDir ? [namespacesDir] : []),
          ...(app.hasCrds ? [`${app.dir}-crds`] : []),
          ...(app.dependsOn ?? []),
          ...(app.usesCrdsOf ?? []).filter((dir) => !app.dependsOn?.includes(dir)),
          ...(app.usesSecrets &&
          props.secretsPath &&
          !app.dependsOn?.includes(SECRETS_KUSTOMIZATION)
            ? [SECRETS_KUSTOMIZATION]
            : [])
        ],
        prune: app.prune ?? true,
        spec: app.healthCheckExprs?.length ? { healthCheckExprs: app.healthCheckExprs } : {},
        timeout: app.timeout
      });
    }

    // If the sops Secret is missing, only this Kustomization (and the apps depending on it)
    // is blocked.
    if (props.secretsPath) {
      child(SECRETS_KUSTOMIZATION, {
        path: props.secretsPath,
        dependsOn: hasNamespaces ? [namespacesDir] : [],
        prune: true,
        spec: {
          decryption: {
            provider: "sops",
            secretRef: { name: props.sopsSecret ?? "sops-age" }
          }
        }
      });
    }

    // Kustomizations waiting for each other are never applied, without an error of Flux: a
    // dependsOn, or a dependency on the CRDs of an app, the other way round
    const cycle = dependencyCycle(dependencies);
    if (cycle !== undefined) {
      throw new Error(
        `Kustomizations depending on each other, never applied: ${cycle.join(" -> ")}\n` +
          "(a dependsOn, a custom resource of an app whose CRD the other app deploys)"
      );
    }
    this.kustomizations = kustomizations;
  }
}

// A cycle of `dependsOn` (name -> its dependencies), from its first name back to it, undefined
// without any
export function dependencyCycle(
  dependsOn: ReadonlyMap<string, readonly string[]>
): string[] | undefined {
  const done = new Set<string>();
  const visit = (name: string, path: readonly string[]): string[] | undefined => {
    if (path.includes(name)) {
      return [...path.slice(path.indexOf(name)), name];
    }
    if (done.has(name)) {
      return undefined;
    }
    for (const dep of dependsOn.get(name) ?? []) {
      const cycle = visit(dep, [...path, name]);
      if (cycle !== undefined) {
        return cycle;
      }
    }
    done.add(name);
    return undefined;
  };
  for (const name of dependsOn.keys()) {
    const cycle = visit(name, []);
    if (cycle !== undefined) {
      return cycle;
    }
  }
  return undefined;
}

// A kind of object, by API group ("" for the core group: PersistentVolumeClaim) and kind: the
// group tells apart the kinds of the same name (the Cluster of CloudNativePG and the one of
// Cluster API), and stays the same across the versions of the API
export interface ObjectKind {
  readonly group: string;
  readonly kind: string;
}

// The annotation by which Flux never deletes an object: neither when it is removed from the
// code, nor when its Kustomization is deleted (prune of the Kustomization or not)
export const FLUX_PRUNE_ANNOTATION = "kustomize.toolkit.fluxcd.io/prune";
/** @deprecated use FLUX_PRUNE_ANNOTATION */
export const PRUNE_ANNOTATION = FLUX_PRUNE_ANNOTATION;

// Sets FLUX_PRUNE_ANNOTATION ("disabled") on every object of `scope` (an app, before its synth) of
// one of `kinds`: what holds data or whose deletion cascades (a database, a volume, a
// cluster), so that a mistake in the code or a partial synth does not delete it. Deleting one
// is then done by hand, after removing it from the code. Returns the annotated objects.
export function disablePrune(scope: IConstruct, kinds: readonly ObjectKind[]): ApiObject[] {
  return annotate(scope, kinds, FLUX_PRUNE_ANNOTATION, "disabled");
}

// The annotation by which Flux deletes and recreates an object its apply cannot change (an
// immutable field)
export const FLUX_FORCE_ANNOTATION = "kustomize.toolkit.fluxcd.io/force";

// Sets FLUX_FORCE_ANNOTATION ("enabled") on every Job of `scope` (an app, before its synth). A
// Job is immutable: one changed by a new chart version (labels, image) fails the dry-run of
// its Kustomization, which blocks every app depending on it. Returns the annotated Jobs.
export function forceJobs(scope: IConstruct): ApiObject[] {
  return annotate(scope, [{ group: "batch", kind: "Job" }], FLUX_FORCE_ANNOTATION, "enabled");
}

// Sets `key: value` on every object of `scope` of one of `kinds`, and returns them
function annotate(
  scope: IConstruct,
  kinds: readonly ObjectKind[],
  key: string,
  value: string
): ApiObject[] {
  const objects = scope.node
    .findAll()
    .filter(ApiObject.isApiObject)
    .filter((obj) => {
      const group = obj.apiVersion.includes("/") ? obj.apiVersion.split("/")[0] : "";
      return kinds.some((k) => k.group === group && k.kind === obj.kind);
    });
  for (const obj of objects) {
    obj.metadata.addAnnotation(key, value);
  }
  return objects;
}

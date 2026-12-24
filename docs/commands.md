# Commands and checks

The commands run in the directory of the cdk8s project (`cdk8s/`), as `npx cdk8s-gitops
<command>`. `npx cdk8s-gitops help` lists them.

Their exit code, as `cdk8s-gitops-automerge`'s:

| Code | |
| --- | --- |
| 0 | done, or the check passed. `help`, `--help` or no command: the usage, on stdout |
| 1 | a check or the command failed |
| 2 | a usage error: an unknown command or option, an option without its value, a missing or extra argument. The usage of the command follows the error |

An error is printed on stderr as `ERROR: <message>`.

## Build

| Command | |
| --- | --- |
| `vendor [--force]` | Downloads what `charts.yaml` declares into `vendor/`, and generates `src/config-vendor.ts` (one constant per source) and the [types of the Helm values](project.md#typed-helm-values), and renders the [CRDs of the charts and the manifests](project.md#the-crds-of-the-charts) for `update-imports`. It deletes the old revisions and the files of a source removed from `charts.yaml` |
| `update-imports` | Writes the imports of `cdk8s.yaml`: the Kubernetes API at `k8sApiVersion`, the CRDs `vendor` renders from the charts and the manifests, the CRDs the project synthesizes (the others), the vendored CRDs. Then run `cdk8s import`. It deletes the types of an import that no longer exists, which `cdk8s import` never does |
| `synth [args]` | Runs `cdk8s synth`. If it fails, the manifests are restored from git: `cdk8s synth` empties the output directory first, and a failing app would otherwise leave a partial output to commit |
| `new <name>` | Scaffolds an app (see [below](#new)) |
| `upgrade [--check] [--vscode]` | Brings the tasks of `mise.toml`, the preset of `renovate.json`, the automerge job and `.vscode/` up to date with this version (see [below](#upgrade)) |
| `pin-images [--init] [--refresh]` | Pins the images by digest (see [below](#pin-images)) |
| `secrets` | `new` starts the secrets of an app, `encrypt` and `decrypt` them, `check`; `age` manages the keys of `.sops.yaml`, `reencrypt` encrypts the files for them (see [Secrets](secrets.md#commands), its [workflow](secrets.md#workflow) and its [keys](secrets.md#managing-the-keys)) |

## Checks

The synth cannot see everything. These checks are meant for the CI:

| Command | Fails when |
| --- | --- |
| `check-synth` | the committed (or staged) manifests differ from a synth from scratch |
| `kubeconform` | a manifest does not match its schema (offline, see below) |
| `check-images` | an image of the manifests does not exist in its registry; with the lock of [`pin-images`](#pin-images), an image is not pinned by it |
| `check-vendor` | `vendor/` or `src/config-vendor.ts` is not what `charts.yaml` declares |
| `check-versions` | a version set in code is not updated by Renovate, or `kubectl` does not target the cluster |
| `secrets check` | a secret is committed in clear (see [Secrets](secrets.md#checks)) |
| `check-namespaces` | a namespaced object of the manifests has no `metadata.namespace` (see below) |

### check-synth

It regenerates the manifests from scratch (`synthCommand`, default `npm run synth`) and compares
them with the ones in the git index: the committed ones in a CI, and locally also what you
staged (`git add`), so you can check a change before committing it. This is what guarantees
that the diff of a pull request is what will be deployed.

### kubeconform

It validates the manifests offline with [kubeconform](https://github.com/yannh/kubeconform): the
Kubernetes schemas at `k8sApiVersion`, and for custom resources the schemas of the CRDs of the
project (the synthesized `<app>-crds/`, the vendored `capi/` and `crds/`: the versions the
cluster runs). The `GitRepository` and the `Kustomization` of `FluxApps` have their schemas
shipped with the package, used when the project does not vendor the CRDs of Flux. Any other
custom resource whose CRD is not in the project is checked against the
[CRDs-catalog](https://github.com/datreeio/CRDs-catalog), downloaded.

### check-images

It checks that every image of the manifests exists in its registry, with a `HEAD` request on its
manifest: nothing is pulled. It works anonymously, or with the credentials of the Docker config
for private images: the file `docker login` writes, `$DOCKER_CONFIG/config.json` (default
`~/.docker/config.json`, its `auths`; credential helpers are not supported). In a CI, write it
from a secret holding a read-only token:

```bash
mkdir -p ~/.docker && printf '{"auths":{"%s":{"auth":"%s"}}}' registry.example.com \
  "$(printf '%s:%s' "$REGISTRY_USER" "$REGISTRY_TOKEN" | base64 -w0)" > ~/.docker/config.json
```

With the lock of [`pin-images`](#pin-images), it also fails on an image not pinned by it (the
manifests and the components of Cluster API), on the `image: { tag }` of a custom resource
without its `repository` (its operator adds its default one: the image is not in the manifests,
so not pinned; write the repository), or an image of the lock no longer used, and checks the
digests. A tag of the lock that points now to another image is a warning, not an error: the
lock keeps its digest.

## pin-images

A tag can be pushed again (a new build, a compromised registry or account): what a node pulls
when a pod starts is then not the image the review of its version saw. `pin-images` pins them:
the lock (`imagesLockFile`, default `images.lock.yaml`, committed) maps each image to the digest
of its manifest (of its index for a multi-architecture image), and the synth writes
`<image>:<tag>@<digest>`, offline:

- `CustomApp` pins every `image` of its objects (a string, or the `{ repository, tag }` of
  custom resources such as those of VictoriaMetrics, whose tag gets the digest), CRDs excepted;
- `CapiComponents` pins the `image:` lines of the components in its ConfigMap.

An image pinned already (the chart of Cilium pins its own) is left as it is. An image a
controller chooses at run time (not in the manifests) is not pinned.

`pin-images` reads the images of the synthesized manifests and of the vendored components of
Cluster API (synth first: the mise task `pin-images` does), asks their registries the digests of
the new ones (as `check-images`: `HEAD`, the Docker config for private images), removes those no
longer used, then synthesizes again if the lock changed. An image already in the lock keeps its
digest: `--refresh` resolves every tag again (after a warning of `check-images`, once the new
image is checked). `mise regenerate` runs it last: a bump by Renovate pins its new images in its
pull request. With a private image, the workflow of Renovate writes the Docker config too, as
the CI does for `check-images` (the `hostRules` of Renovate are not read by the commands it
runs).

Without the lock file nothing is pinned, and `pin-images` does nothing: `--init` creates it. The
first synth after it changes the image of every workload, which the cluster rolls out once.

### Watching the pinned images

The lock keeps the digest of an image whose tag was pushed again: the cluster still runs what
was reviewed, but someone must know (a new build of the tag, or a compromise), and a digest
deleted from its registry stops the next pod on a new node (a replaced node has no image in
cache). `check-images` sees it in a pull request only. `PinnedImagesExporter` watches it from
the cluster, without git nor CI: every few hours, it lists the pods, and for each image pinned
by digest (`<image>:<tag>@<digest>`) asks its registry whether the digest exists and whether
the tag still points to it:

```ts
import { PinnedImagesExporter } from "@vates/cdk8s-gitops";

new PinnedImagesExporter(this, "pinned-images", {
  namespace: "monitoring",
  exclude: ["git.example.com/"] // private registries: its requests are anonymous
});
```

Its metrics, scraped by a `VMServiceScrape` (`vmServiceScrape: false` for another scraper):

| Metric | |
| --- | --- |
| `pinned_image_status{image, status}` | 1 for the status of each image: `ok`, `moved` (its tag points to another image, or no longer exists), `missing` (its digest no longer exists), `error` (the registry cannot be asked) |
| `pinned_images_check_success` | 1 if the last check could list the pods |
| `pinned_images_last_check_timestamp_seconds` | the end of the last check: an alert on its age sees an exporter that no longer checks |

An image in `error` is checked again in the same check, 3 times one minute apart (the network of
a new pod, a registry down for a while), and the first check waits 10 seconds after the start of
the pod. Its log tells why an image is not `ok` (the HTTP status of the registry, the error of
the network, the digest its tag points to).

It needs to list the pods of every namespace (a ClusterRole with that only) and to reach the
registries. Node runs its program (the compiled `registry.js` and
`pinned-images-exporter-main.js` of this package, in a ConfigMap) on the official image of Node,
`PINNED_IMAGES_EXPORTER_IMAGE` (an exact version, pinned by the lock as the others); `image`
gives another one, for example a constant of the versions file that Renovate updates.

### check-vendor

It checks that every source of `charts.yaml` is vendored at the declared version (the `version`
of a chart's `Chart.yaml`, the URL recorded in `<file>.source`), with no other revision and no
undeclared file left in `vendor/`, and that the CRDs written next to the charts and the manifests
(`<source>.crds/`) are those they render. It also checks that `src/config-vendor.ts` has exactly the
constants `vendor` generates, and that the import directory of `cdk8s.yaml` has no types of an
import it no longer lists.

Without it, a revision bumped without running `vendor` would pass the CI: the synth would keep
using the old vendored chart. This happens with a Renovate pull request whose post-upgrade
tasks did not run.

### check-versions

Some versions are set in code, outside `charts.yaml`: an image that no chart deploys, for
example. They live in `src/versions.ts` (`versionsFile`), each an `export const` with a
`renovate:` comment that tells Renovate where to look for new versions:

```ts
// renovate: datasource=docker depName=victoriametrics/victoria-logs
export const VICTORIA_LOGS_VERSION = "v1.53.0";
```

`check-versions` fails if a constant is not read by a custom manager of `renovate.json` (a
package, a version and a datasource): without its comment, it would silently stay on its
version forever. It reads the regexes from `renovate.json` and from the installed
[preset](renovate.md), so it sees what Renovate sees. The preset has the manager of these
comments; a project without it declares its own:

```json
{
  "customManagers": [{
    "customType": "regex",
    "managerFilePatterns": ["cdk8s/src/versions.ts"],
    "matchStrings": ["// renovate: datasource=(?<datasource>\\S+) depName=(?<depName>\\S+)\\nexport const \\w+ = \"(?<currentValue>[^\"]+)\""]
  }]
}
```

It also checks that the `renovate.json` extends the preset at the installed version of the
package, and that the `kubectl` of `mise.toml` (if pinned) targets the minor of
`k8sApiVersion`.

### check-namespaces

`helm template` leaves `metadata.namespace` to the templates of a chart, and some forget it (the
ServiceAccount of podinfo): such an object is not created in the namespace of its app, and
nothing else fails. `check-namespaces` reads the manifests of `distDir` (the CRDs apart) and
fails on each object without a namespace whose kind is namespaced:

```
ERROR: ../cdk8s-dist/prod/podinfo/ServiceAccount.podinfo.k8s.yaml: ServiceAccount podinfo has no metadata.namespace
```

`Helm` sets its `namespace` on the namespaced objects of the chart: the fix is the `namespace` of
the `Helm` (or `applyChartNamespace(helm, <namespace>)` for a `cdk8s.Helm`), `metadata.namespace`
in the code otherwise. The scope of a kind comes from the APIs of Kubernetes and from the CRDs of the project:
those its apps deploy (`<app>-crds/`), those `vendor` renders from the charts, `crdImports`,
`capiComponents`. A custom resource of a CRD installed by another project, without a namespace,
fails too, its scope unknown: if cluster-scoped, add its kind to `clusterScopedKinds`
(`{ "cdk8s-gitops": { "clusterScopedKinds": ["ClusterIssuer"] } }` in `package.json`).

## ci

`cdk8s-gitops ci` runs the steps of `ciSteps` in order. It runs every step, even after a
failure, so that you see all the problems at once, then prints a summary and fails if a step
failed. The CI runs it, and so do the developers before pushing: one list of checks instead of
one per runner. In GitHub or Gitea Actions, each step is a group of the log.
`--skip <step>[,<step>]` skips steps, for example `check-images` without the credentials of a
private registry.

A step is a command of `cdk8s-gitops` (`check-vendor`, `check-versions`, `check-synth`,
`kubeconform`, `check-images`, `check-secrets`, `check-namespaces`), or `{ "name", "run" }`, a
shell command of the project. By default: Prettier on `src/` and `test/`, `npm run lint`,
`npm test`, then the seven commands. To add a check of your own, list them all:

```json
{
  "cdk8s-gitops": {
    "ciSteps": [
      { "name": "check-format", "run": "npx --no-install prettier --check \"src/**/*.ts\" \"test/**/*.ts\"" },
      { "name": "lint", "run": "npm run lint" },
      { "name": "test", "run": "npm test" },
      "check-vendor",
      "check-versions",
      "check-synth",
      "kubeconform",
      "check-images",
      { "name": "check-gateway-api", "run": "npm run build && node lib/tools/check-gateway-api.js" },
      "check-secrets",
      "check-namespaces"
    ]
  }
}
```

## new

`cdk8s-gitops new <name> [--resource] [--chart <chart>]` scaffolds an app (`<name>` in
kebab-case):

- `src/charts/<name>.ts`: the Helm chart `<name>` (or `<chart>`) if it is vendored, with typed
  values when `vendor` generated their types. Otherwise, or with `--resource`, a Deployment and
  a Service;
- its namespace, added first to the `NAMESPACES` object of `src/config.ts` (unless the key
  exists);
- its entries in the arrays of `appRegistrations`, with the import of the chart class where an
  entry uses it.

Every change is computed before any file is written: on an error, the project is left as it
was. The files are then formatted with the Prettier of the project.

By default, the app is added to `APPS` in `src/main.ts`. A project that lists its Flux apps
elsewhere registers them there too:

```json
{
  "cdk8s-gitops": {
    "appRegistrations": [
      {
        "file": "src/main.ts",
        "array": "APPS",
        "entry": "{ dir: \"{{name}}\", name: \"{{name}}\", build: (app, name) => new {{className}}(app, name) }"
      },
      { "file": "src/charts/fluxcd-apps.ts", "array": "FLUX_APPS", "entry": "{ dir: \"{{name}}\" }" }
    ]
  }
}
```

In an entry, `{{name}}` is the app, `{{className}}` its chart class, and `{{namespaceKey}}` its
key in `NAMESPACES`.

## upgrade

`cdk8s-gitops upgrade [--check]` (the mise task `upgrade`) brings the `mise.toml` of the
repository up to date with the installed version: the tasks `init` writes are rewritten as this
version writes them, those missing added at the end. The rest is kept as written: the tools and
their versions, `task_config`, the tasks of the project itself (e.g. a `cilium-preflight`), the
comments. The tasks follow the options of the repository, as `init` chose them: `sops`,
`secret-*`, `unsops`, `age-*` with a `.sops.yaml`, `pre-commit` with `.githooks/pre-commit`.

A task of `init` changed by hand is overwritten: give it another name to keep it.

It also sets the tag of the Renovate preset in `extends` of `renovate.json` to the installed
version, as `check-versions` requires, the rest of the file unchanged: Renovate bumps it with
the package in its pull request, a bump by hand did not.

In the CI workflow (`.gitea/workflows/ci.yaml`, `.github/workflows/ci.yaml`), the `automerge`
job checks out the base branch: it adds `ref: ${{ github.base_ref }}` under `with:` of its
`actions/checkout` step, the rest of the file unchanged (before 0.26.0, the token that can merge
ran the code of the pull request, see [Renovate](renovate.md#security)). A `ref` of another
value is left as it is, and `upgrade` fails: fix it by hand.

In `.vscode/` (see [init](getting-started.md#init)), it adds what `extensions.json` and
`settings.json` lack: an extension, a setting, a key of a setting (a directory of
`files.readonlyInclude`). The values of the project are kept: to turn a setting off, change its
value rather than deleting it, and list an extension you do not want in
`unwantedRecommendations`. A file with comments is left as it is, said in the output. Without
`.vscode/` (`init --no-vscode`), nothing: `--vscode` creates it, the way to add it to a project
of an older `init`.

`--check` writes nothing and fails if a task, the preset, the automerge job or `.vscode/` is not
up to date.

Renovate runs it in the pull request of a bump of this package
([Renovate](renovate.md)): a change of the workflow is in the pull request, which is then
reviewed (the automerge never merges a change of `.gitea/` or `.github/`). The other files
`init` wrote (`charts.yaml`, `src/`, the rest of the workflows and of `renovate.json`) are the
project's own: their changes are in the CHANGELOG ("Upgrading").

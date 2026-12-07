# cdk8s-gitops

GitOps with [cdk8s](https://cdk8s.io): the Kubernetes manifests of a cluster are written in TypeScript, **synthesized into a directory committed to git** and deployed from there by a GitOps engine (Flux, Argo CD). What goes into the cluster is the reviewed diff of a pull request, and every input of the synth is in the repository:

- **vendored sources**: Helm charts, Git paths, manifests, CRDs, Grafana dashboards, alerting rules, declared with their version in `charts.yaml` and downloaded into `vendor/` (committed: the synth needs no network, a version bump is a diff);
- **typed constructs**: the Kubernetes API at the version of the cluster, the CRDs of the vendored charts, the types of the Helm values (from `values.schema.json`, else inferred from `values.yaml`: the keys of its defaults only);
- **checks for the CI**: the committed manifests are exactly what the code generates, they match the Kubernetes and CRD schemas, their images exist;
- **secrets with sops**: the Secrets are cdk8s code too, kept in git encrypted (age), synthesized into encrypted manifests the GitOps engine decrypts, never committed in clear (CI check, pre-commit hook);
- **Flux**: one `Kustomization` per app directory, in dependency order, generated from the list of apps.

The library (constructs, `vendor`, the checks) needs only node, helm and git. Around it, `init` and the documentation assume an opinionated stack, each part optional: [mise](https://mise.jdx.dev) for the tools and tasks, [Flux](https://fluxcd.io) as the GitOps engine, [sops](https://getsops.io) with [age](https://age-encryption.org) for the secrets, and [Gitea](https://about.gitea.com) Actions for the CI and a self-hosted [Renovate](https://docs.renovatebot.com) (with the automerge of what deploys nothing). It runs the Kubernetes clusters of [Vates](https://vates.tech).

## What is in it

| | |
| --- | --- |
| `Helm<Values>` | `cdk8s.Helm` with typed values (`Helm<DeepPartial<Values>>`: only the overridden keys), the `--kube-version` of `charts.yaml` and the `--api-versions` of a real cluster (`HELM_API_VERSIONS`: `helm template` has no cluster to ask) |
| `Chart`, `CustomApp` | stable object names, one file per object (`<Kind>.<name>.k8s.yaml`, `<Kind>.<namespace>.<name>` when two namespaces share a name), the CRDs of an app moved to `<app>-crds/` (applied first, never pruned) |
| `applyChartNamespace`, `helmObject` | the namespace `helm template` leaves out; patch an object of a chart, failing if a new chart version no longer renders it |
| `cdk8s-gitops vendor` | download `charts.yaml` into `vendor/`, generate `src/config-vendor.ts` (one constant per source) and the types of the Helm values; delete the old revisions and the files of a source removed from `charts.yaml` |
| `cdk8s-gitops update-imports` | write the imports of `cdk8s.yaml`, then `cdk8s import`; delete the types of an import that no longer exists (`cdk8s import` never does) |
| `cdk8s-gitops synth` | `cdk8s synth`; if it fails, the manifests are restored from git: an app that fails leaves no partial output to commit (`cdk8s synth` empties the directory first) |
| `cdk8s-gitops check-synth` | fail if the committed manifests differ from a synth from scratch |
| `cdk8s-gitops kubeconform` | validate the manifests offline: Kubernetes schemas, and for custom resources the schemas of the CRDs of the project (synthesized `<app>-crds/`, vendored `capi/` and `crds/`: the versions the cluster runs), else the [CRDs-catalog](https://github.com/datreeio/CRDs-catalog) |
| `cdk8s-gitops check-images` | fail if an image of the manifests does not exist in its registry (`HEAD` of the manifest, nothing pulled): anonymously, or with the credentials of the Docker config for private images |
| `cdk8s-gitops check-vendor` | fail if `vendor/` or `src/config-vendor.ts` is not what `charts.yaml` declares: a revision bumped without `vendor` (see [Checks](#checks)) |
| `cdk8s-gitops check-versions` | fail if a version of `src/versions.ts` is not updated by Renovate, or if kubectl (`mise.toml`) does not target the minor of `k8sApiVersion` (see [Checks](#checks)) |
| `cdk8s-gitops ci` | run the checks of the project in order, all of them, then a summary: one list for the CI and the developers (see [CI](#ci)) |
| `cdk8s-gitops new` | scaffold an app: its chart, its namespace, its registrations (see [New app](#new-app)) |
| `cdk8s-gitops secrets` | `encrypt`, `decrypt` the code of the secrets with sops, `check` that nothing is committed in clear (see [Secrets](#secrets-sops)) |
| `SharedSecret`, `RegistryPullSecret` | the same Secret in several namespaces; an image pull Secret (`dockerConfigJson`) |
| `FluxKustomizations`, `fluxApps` | the Flux of an environment: its `GitRepository` and one `Kustomization` per app directory (see [Flux](#flux)) |
| `disablePrune` | the objects of some kinds (databases, volumes, clusters) never deleted by Flux (see [Flux](#flux)) |
| `forceJobs` | every Job recreated by Flux when it changes (immutable: see [Flux](#flux)) |
| `ciliumPreflightMain`, `CILIUM_PREFLIGHT_VALUES` | the pre-flight check of a Cilium upgrade on the cluster, before merging it (see [Cilium upgrades](#cilium-upgrades)) |
| `podSecurityLabels`, `podSecurityProblems` | the Pod Security level of a namespace; the pods of the manifests breaking the level of their namespace (see [Pod Security](#pod-security)) |
| `renovate-preset.json` | the Renovate preset of a project: the sources of `charts.yaml` and the versions of `src/versions.ts`, regenerated in the PR (see [Renovate](#renovate)) |

## Installation

```bash
npm install @vates/cdk8s-gitops
```

`cdk8s` and `constructs` are peer dependencies: the ones of the project. The commands need `helm` (vendor, synth), `git` and `curl` (vendor), `kubeconform` (kubeconform), `sops` (secrets).

## Getting started

From a workstation with nothing installed (Linux or macOS) to a repository deployed by Flux. Everything but `git`, `curl` and `kubectl` access to the cluster comes from [mise](https://mise.jdx.dev): node (hence `npm` and `npx`), helm, kubeconform, sops and age, at the versions the repository pins.

**1. mise**, then node for the commands run outside a repository (`npx`):

```bash
curl https://mise.run | sh
echo 'eval "$(~/.local/bin/mise activate bash)"' >> ~/.bashrc   # zsh: ~/.zshrc, activate zsh
exec $SHELL                                                     # a new shell, mise active
mise use -g node@24                                             # node, npm, npx
node --version && npx --version
```

**2. Your age key** (with sops: the secrets are encrypted for it), once per person. Its private part stays in `~/.config/sops/age/keys.txt`, where sops looks for it; the public key (`age1pq1...`) is the one given to `init`, and to the people adding you to a repository. A post-quantum key (`-pq`, the default of `age-keygen` from age 1.4.0; sops from 3.12.0 decrypts with it, and Flux with it: its kustomize-controller v1.10.1 has sops 3.13.3): a classic key (`age1...`, or an `ssh-ed25519` public key, which sops also accepts) could be broken by a quantum computer, and the secrets encrypted for it today, kept in git, decrypted then.

```bash
mkdir -p ~/.config/sops/age
mise exec age@1.3.2 -- age-keygen -pq -o ~/.config/sops/age/keys.txt   # prints "Public key: age1pq1..."
```

**3. The repository**: create it empty on your Gitea (no README), clone it, generate the project ([New repository](#new-repository)), then follow the steps `init` prints:

```bash
git clone https://<gitea>/<org>/<repo>.git && cd <repo>
npx --yes @vates/cdk8s-gitops@latest init --age-recipient age1... --k8s-version 1.37.3
mise trust && mise install       # the tools of mise.toml
mise dependances                 # npm install, the git hooks
mise run import                  # the types of Kubernetes (src/imports/)
mise synth                       # cdk8s-dist/
mise ci -- --skip check-images   # the checks of the CI (check-images: with the network)
git add -A && git commit -m "feat: the project" && git push -u origin main
```

**4. The Actions secrets of the repository** (Settings, Actions, Secrets), for its CI and its Renovate:

| Secret | |
| --- | --- |
| `RENOVATE_TOKEN` | a token of the Renovate bot account (`--bot`, default `renovate-bot`), a collaborator of the repository with write access (it merges what deploys nothing) |
| `RENOVATE_GITHUB_COM_TOKEN` | a github.com token without any permission: release lookups, changelogs, the preset (the GitHub API is rate-limited without a token) |

**5. Flux on the cluster**: the `README.md` that `init` wrote (Flux): Flux installed, the Secrets `git-credentials` and `sops-age` of `flux-system` created by hand (never committed), the public key of the cluster added to `.sops.yaml`, then `kubectl apply -f cdk8s-dist/prod/fluxcd-git/` once. From then on, a merge into `main` is deployed.

**Then**, an app: `mise new <name>` (a Helm chart: in `cdk8s/charts.yaml` first, `mise regenerate`), `mise synth`, a pull request; the diff of `cdk8s-dist/` is what changes in the cluster.

## New repository

`cdk8s-gitops init`, at the root of a new repository (its `origin` is the repository the Flux of the cluster follows), writes a minimal project that passes its CI:

```bash
npx --yes @vates/cdk8s-gitops init --age-recipient age1... [--k8s-version 1.37.3]
```

- `cdk8s/`: the project in the layout below, its tooling (TypeScript, ESLint, Prettier, Jest) at the versions of the package; one environment `prod`, the app `namespaces` (labeled with their Pod Security level, `restricted` by default) and the [Flux](#flux) of the cluster (`fluxcd-git`: its GitRepository, the root Kustomization, one Kustomization per app); `APPS` of `src/main.ts`, where [`new`](#new-app) adds an app; tests of the namespaces and of the Pod Security levels;
- `mise.toml`: the tools, `kubectl` at `--k8s-version` (`k8sApiVersion`: its minor, `x.y.0`, the types `cdk8s import` has), and the tasks (`synth`, `regenerate`, `new`, `ci`, `sops`...);
- `.gitea/workflows/`: the CI (`mise ci`) and the self-hosted [Renovate](#renovate) (Actions secrets `RENOVATE_TOKEN`, `RENOVATE_GITHUB_COM_TOKEN`), `renovate.json` extending the preset at the installed version;
- [sops](#secrets-sops): `.sops.yaml` for the `--age-recipient`s (once per person; the key of the cluster added once created), `cdk8s-secrets/prod/`, an example secret;
- `.githooks/`: the pre-commit hook refusing a secret in clear.

**Several clusters** in one repository: `--cluster <name>`, once per cluster (default: one environment, `prod`). Each is an environment: its manifests in `cdk8s-dist/<cluster>/`, its Secrets in `cdk8s-secrets/<cluster>/` with its own rule in `.sops.yaml` (a cluster decrypts its Secrets only), its Flux. An app goes on every cluster, or on the ones of its `clusters` in `APPS`; its namespace on the ones of `NAMESPACE_CLUSTERS` (`src/config.ts`), and a test checks that each cluster has the namespaces of its apps. `crdSourceDir` lists the clusters: the CRDs of each are imported. The Kubernetes version (`k8sApiVersion`, kubectl) is the one of every cluster.

Each part but `cdk8s/` is optional: `--no-mise` (with `--no-gitea --no-renovate`: they run the tasks of mise), `--no-gitea`, `--no-renovate`, `--no-sops`, `--no-hooks`. `--name` (default: the directory) names the project, `--git-url` (default: `origin`) the repository of Flux. Renovate talks to the Gitea of that URL (`--gitea-url https://<host>` otherwise), as the bot `--bot` (default `renovate-bot`), its commits by `--bot-email` (default `renovate@<host>`), the author the automerge accepts. Nothing is downloaded and no file overwritten: an existing one fails, nothing written. Then, as it prints: `mise dependances`, `mise run import` (the types of Kubernetes), `mise synth`, `mise ci`, and the bootstrap of Flux (the `README.md` it writes).

## Usage

A project, with the default layout:

```
cdk8s/
  charts.yaml            what is vendored, k8sApiVersion
  cdk8s.yaml             written by update-imports
  package.json
  src/
    main.ts              one CustomApp per app, synthesized into ../cdk8s-dist/<env>/<app>/
    config-vendor.ts     generated by vendor
    imports/             generated by cdk8s import (helm-values/: by vendor)
  vendor/                generated by vendor, committed
cdk8s-dist/<env>/<app>/  the synthesized manifests, committed, deployed
```

`charts.yaml`:

```yaml
k8sApiVersion: 1.37.0
helmCharts:
  - repo: oci://quay.io/jetstack/charts
    name: cert-manager
    revision: 1.21.2
manifests:
  - name: gateway-api
    url: https://github.com/kubernetes-sigs/gateway-api/releases/download/v1.6.3/standard-install.yaml
crdImports: []      # CRDs created at runtime by an operator: imported, never deployed
capiComponents: []  # Cluster API provider components: their CRDs, imported only
dashboards: []      # Grafana dashboards (JSON)
rules: []           # Prometheus rule files or PrometheusRules
```

A chart:

```ts
import { Construct } from "constructs";
import { Chart, Helm, applyChartNamespace } from "@vates/cdk8s-gitops";
import { CERT_MANAGER_CHART_DIR } from "../config-vendor";
import { CertManagerValues } from "../imports/helm-values/cert-manager";

export class CertManager extends Chart {
  constructor(scope: Construct, id: string) {
    super(scope, id);
    const helm = new Helm<CertManagerValues>(this, "cert-manager", {
      chart: CERT_MANAGER_CHART_DIR,
      namespace: "cert-manager",
      values: { crds: { enabled: true } }
    });
    applyChartNamespace(helm, "cert-manager");
  }
}
```

**The types of the values** (`src/imports/helm-values/`, by `vendor`) come from the `values.schema.json` of the chart, else are inferred from its `values.yaml` merged with the ones of its subcharts: an object accepts the keys of its defaults only, an empty object, empty array or `null` anything. A schema often marks the keys with a default as required, an inferred type has every key of `values.yaml`: `Helm<DeepPartial<Values>>` sets only the overridden ones, a wrong key is still an error. A value the chart passes through without listing its keys (the spec of a custom resource, free flags) is completed where it is set, with the type of its CRD when there is one:

```ts
type StackValues = DeepPartial<VictoriaMetricsK8SStackValues> & {
  vmagent?: { spec?: VmAgentProps["spec"] };
};
new Helm<StackValues>(this, "victoria-metrics", { chart: STACK_CHART_DIR, values: { ... } });
```

`src/main.ts`:

```ts
import { CustomApp } from "@vates/cdk8s-gitops";

const app = new CustomApp({ outdir: "../cdk8s-dist/prod/cert-manager" });
new CertManager(app, "cert-manager");
app.synth();
```

`package.json` scripts, and the CI runs the checks:

```json
{
  "scripts": {
    "build": "tsc",
    "synth": "npm run build && cdk8s-gitops synth",
    "vendor": "cdk8s-gitops vendor && prettier --write --log-level warn src/config-vendor.ts",
    "update-imports": "cdk8s-gitops update-imports && cdk8s import --check-upgrade=false"
  }
}
```

```bash
npx cdk8s-gitops check-synth && npx cdk8s-gitops kubeconform && npx cdk8s-gitops check-images \
  && npx cdk8s-gitops check-vendor && npx cdk8s-gitops check-versions
```

**Private images** (`check-images`): the credentials of their registry, as `docker login` stores them in `$DOCKER_CONFIG/config.json` (default `~/.docker/config.json`, `auths`; credential helpers are not supported). In a CI, from a secret holding a read-only token:

```bash
mkdir -p ~/.docker && printf '{"auths":{"%s":{"auth":"%s"}}}' git.example.com \
  "$(printf '%s:%s' "$REGISTRY_USER" "$REGISTRY_TOKEN" | base64 -w0)" > ~/.docker/config.json
```

After a change of `charts.yaml`: `npm run vendor && npm run synth && npm run update-imports && npm run synth` (the CRDs of a new chart are synthesized, then imported).

### Checks

What the synth cannot see, for the CI:

- **`check-vendor`**: every source of `charts.yaml` is vendored at the declared version (the `version` of a chart's `Chart.yaml`, the URL recorded in `<file>.source`), with no other revision nor undeclared file left in `vendor/`, `src/config-vendor.ts` has exactly the constants `vendor` generates, and the import directory of `cdk8s.yaml` has no types of an import it no longer lists. A revision bumped without `vendor` (a Renovate PR whose post-upgrade tasks did not run) would otherwise pass: the synth keeps using the old vendored chart.
- **`check-versions`**: the versions set in code, outside `charts.yaml` (`versionsFile`, if it exists), are each an `export const` read by a custom manager of `renovate.json` (a package, a version and a datasource): a constant without its `renovate:` comment would silently stay on its version forever. The regexes are read from `renovate.json`, so this is what Renovate sees. And the `kubectl` of `mise.toml` (if pinned) targets the minor of `k8sApiVersion`, the single source of the Kubernetes version of the cluster.

```ts
// renovate: datasource=docker depName=victoriametrics/victoria-logs
export const VICTORIA_LOGS_VERSION = "v1.53.0";
```

```json
{
  "customManagers": [{
    "customType": "regex",
    "managerFilePatterns": ["cdk8s/src/versions.ts"],
    "matchStrings": ["// renovate: datasource=(?<datasource>\\S+) depName=(?<depName>\\S+)\\nexport const \\w+ = \"(?<currentValue>[^\"]+)\""]
  }]
}
```

### CI

`cdk8s-gitops ci` runs the steps of `ciSteps`, in order: every one, even after a failure (all the problems at once), then a summary; it fails if one failed. The CI runs it, and the developers before pushing: one list of checks instead of one per runner. In GitHub or Gitea Actions, each step is a group of the log. `--skip <step>[,<step>]` skips steps, e.g. `check-images` without the credentials of the private registry.

A step is a command of `cdk8s-gitops` (`check-vendor`, `check-versions`, `check-synth`, `kubeconform`, `check-images`, `check-secrets`), or `{ "name", "run" }`, a shell command of the project. The default: Prettier on `src/` and `test/`, `npm run lint`, `npm test`, then the six commands. A project with a check of its own lists them all:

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
      "check-secrets"
    ]
  }
}
```

### New app

`cdk8s-gitops new <name> [--resource] [--chart <chart>]` scaffolds an app (kebab-case `<name>`):

- `src/charts/<name>.ts`: the Helm chart `<name>` (or `<chart>`) if it is vendored, its values typed when `vendor` generated their types; else (or with `--resource`) a Deployment and a Service;
- its namespace, first in the `NAMESPACES` object of `src/config.ts` (unless it has the key already);
- its entries in the arrays of `appRegistrations`, the class of the chart imported where an entry uses it.

Every change is computed before any file is written: an error leaves the project as it was. The files are then formatted with the Prettier of the project. By default the app is added to `APPS` of `src/main.ts`; a project whose Flux apps are listed apart registers there too:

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

In an entry, `{{name}}` is the app, `{{className}}` its chart class, `{{namespaceKey}}` its key in `NAMESPACES`.

## Secrets (sops)

The Secrets are written as cdk8s code, in clear in `src/secrets/` (**gitignored**), and committed encrypted with [sops](https://github.com/getsops/sops) and [age](https://age-encryption.org):

```
cdk8s/src/secrets/<app>.ts          the code, in clear: gitignored, never committed
cdk8s/secrets/<app>.ts.sops         the same code, encrypted (whole file): to share it
cdk8s-secrets/<env>/<app>/          the Secrets it synthesizes, encrypted (values only): deployed
```

A file of `src/secrets/` whose default export is a `Chart` class is an app, synthesized for every environment of the project (`ENVIRONMENTS`, exported by `src/environments.ts`: objects with a `name`), which it receives as third argument; any other file (a helper) is only encrypted:

```ts
import { Construct } from "constructs";
import { Chart, SharedSecret } from "@vates/cdk8s-gitops";
import { Environment } from "../environments";

export default class DatabaseSecrets extends Chart {
  constructor(scope: Construct, id: string, env: Environment) {
    super(scope, id);
    new SharedSecret(this, "db", {
      name: "db",
      namespaces: ["app", "backup"],
      stringData: { password: env.name === "prod" ? "..." : "..." }
    });
  }
}
```

```bash
npm run build && npx cdk8s-gitops secrets encrypt   # after a change of src/secrets/ (--prune: delete what was removed)
npx cdk8s-gitops secrets decrypt                    # after a pull (--force: discard local changes)
npx cdk8s-gitops secrets check                      # CI: nothing in clear (no key needed)
npx cdk8s-gitops secrets check --staged             # pre-commit hook: the same, on the staged files
```

`encrypt` re-encrypts only what changed (sops is not deterministic): encrypting twice gives no diff. It synthesizes first, so a failing app encrypts nothing; the plain manifests only exist in a private temporary directory.

`.sops.yaml`, at the root of the repository, gives the age recipients (post-quantum keys, `age-keygen -pq`: see [Getting started](#getting-started)): the people (their age or ssh-ed25519 public keys) for the code, the people and the key of the cluster for the manifests of its environment, of which only the values are encrypted (metadata stays readable in the diffs):

```yaml
keys:
  - &cluster_prod age1...   # private key: the sops-age Secret of the cluster, created by hand
  - &team age1...
creation_rules:
  - path_regex: cdk8s-secrets/prod/.*\.yaml$
    encrypted_regex: ^(data|stringData)$
    age: [*cluster_prod, *team]
  - path_regex: cdk8s/secrets/.*\.sops$
    age: [*team]
```

After a change of the recipients, `secrets encrypt` re-encrypts every file. `check` fails on:

- an age private key, anywhere;
- a file of `src/secrets/` committed;
- an encrypted file that is not (no `sops.mac`), a value left in clear, or encrypted for other recipients than `.sops.yaml`;
- a `Secret` in clear in any YAML file (except the vendored Helm templates);
- a `KubeSecret`, `SharedSecret` or `RegistryPullSecret` in the code (`src/`) out of `src/secrets/`, `src/secrets.example/` (examples with fake values) and `src/imports/`: it would be synthesized in clear;
- a `.sops.yaml` that sops cannot load.

The pre-commit hook, e.g. `.githooks/pre-commit` (`git config core.hooksPath .githooks`):

```bash
#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)/cdk8s"
exec npx cdk8s-gitops secrets check --staged
```

## Renovate

`renovate-preset.json`, published with the package, is the Renovate configuration of a repository with the project in `cdk8s/`:

- a custom manager per section of `charts.yaml` (`helmCharts` from an HTTP repository or an OCI registry, `gitRepositories`, `capiComponents`, `manifests` of GitHub releases, `dashboards` by tag or commit, `rules`), each source in its section only, with its `depType` (labels, commit topic), and the versions of `src/versions.ts` (`// renovate:` comment, see [Checks](#checks));
- a bump in `cdk8s/` regenerates the output in its PR (`mise run install`, `mise run regenerate`: vendor, synth, imports), committed with it; the CI (`check-vendor`, `check-synth`) fails otherwise;
- commit scopes (`k8s` for what runs in the cluster, `cdk8s`, `tools`, `ci`), `kubectl` on the minor of `k8sApiVersion`, the TypeScript tooling (`node` on its LTS, TypeScript 6, jest grouped, dev tooling grouped).
- a PR behind its base branch is rebased (`rebaseWhen: behind-base-branch`) and its output regenerated: the CI checks what the merge gives, never a PR merged on an old base (another PR may have changed the same output);
- a version is proposed once it is 3 days old (`minimumReleaseAge`): a compromised release (a hijacked account, tag or registry) is usually found and withdrawn within days; `osvVulnerabilityAlerts`: a `[SECURITY]` PR right away for a vulnerable package (see below).

**Release age.** Until it is 3 days old, an update waits under "Pending Status Checks" of the Dependency Dashboard. Not delayed:

- what has no release date (`minimumReleaseAgeBehaviour: timestamp-optional`, held forever otherwise): the images and OCI Helm charts outside Docker Hub (ghcr.io, quay.io, Gitea… give none), the dashboards pinned to a commit (`git-refs`). Renovate warns about them in the Dependency Dashboard. The HTTP Helm repositories (`created` of their index), GitHub, npm and Docker Hub have one.

The vulnerability alerts (OSV database) cover the packages (npm…), not the images nor the charts. A critical fix needed now: tick it in the Dependency Dashboard, or bump it by hand (`charts.yaml`, `mise run regenerate`). The urgency is also what an attacker relies on: first check that the advisory comes from the project itself, that the release is published as usual (same repository and maintainers, signed tag if they sign) and that its diff is the announced fix.

A repository extends it at the tag of the installed version, read by Renovate from the git repository of the package on github.com (whatever the platform of the repository):

```json
{
  "extends": ["config:recommended", "github>vatesfr/cdk8s-gitops:renovate-preset#v0.17.0"],
  "customManagers": [],
  "packageRules": []
}
```

- Its own managers and rules come after the ones of the preset: a rule of the repository overrides a rule of the preset.
- The tag is bumped with the package, in the same PR: the preset has a manager of it (same dependency, `@vates/cdk8s-gitops`). `check-versions` fails if it is not the installed version, and reads the custom managers of the installed preset.
- Renovate needs to read github.com (a token without any permission, `GITHUB_COM_TOKEN`: rate limits), and to run the post-upgrade commands (`allowedCommands`: `^mise trust$`, `^mise run install$`, `^mise run regenerate$`).

**Automerge of what deploys nothing.** Renovate decides its `automerge` from the package and the files it bumps, before the post-upgrade commands: it cannot tell whether a bump changes the synthesized manifests (a new tag of a source of alerting rules may have the same file, or not). `cdk8s-gitops-automerge`, a job of the CI once the checks passed (`init` writes it with Renovate), merges a PR through the Gitea API when:

- it is a PR of the bot (`--author`, default `renovate-bot`) on a `renovate/` branch, every commit of the bot (`--author-email`, its `RENOVATE_GIT_AUTHOR`: a commit pushed by someone else on the branch is reviewed), not a draft;
- its head is the commit the CI checked (`--sha`, `head_commit_id` of the merge: a commit pushed since is not merged);
- it changes nothing Flux deploys (`distDir`, `secretsDistDir`), nor the encrypted code of the secrets (`encryptedSecretsDir`), `renovate.json`, `.gitea/`, `.github/`, `.sops.yaml` (the PR runs its own version of the CI).

Otherwise it prints why and succeeds: the PR waits for a review.

Once a PR merged, the other PRs of the same Renovate run are behind the base branch, rebased by Renovate only (their output regenerated; Gitea cannot rebase a lock file that conflicts). `--dispatch renovate.yaml` runs the workflow of Renovate right away instead of next week (Renovate updates its branches outside its `schedule`: `updateNotScheduled`): it rebases them, their CI runs again, the next one that deploys nothing is merged and runs Renovate again, until none is left: one PR merged per run of Renovate and of the CI. The PRs waiting for a review are rebased too (their CI runs again). The workflow must have `workflow_dispatch` (Gitea 1.23 or later for the API). The CI (`check-vendor`, `check-synth`) guarantees that the committed output is the one of the code, so nothing changes in the cluster. Merged automatically, e.g.: the TypeScript tooling, `@vates/cdk8s-gitops`, the tools of `mise.toml`, a chart, dashboard or rules source whose render does not change. The release age (above) still applies.

The job has the token of the bot, which can merge (Actions secret `RENOVATE_TOKEN`), in a PR whose packages are not reviewed yet: no action but the checkout (the node of the runner image, not `mise-action`), `npm ci --ignore-scripts`, and `cdk8s-gitops-automerge` is a command of its own that loads no package (the CLI `cdk8s-gitops` loads them all). A branch protection of the base branch must let the bot merge (no approval required of it). An existing repository copies the `automerge` job of the CI that `init` writes.

## Flux

`FluxKustomizations` is the Flux of an environment, synthesized with the apps, into the directory its root `Kustomization` applies:

```
<dir>-crds    the CRDs of an app (CustomApp moves them there)   no dependency, never pruned
namespaces    the app of the Namespaces                          (if there is one)
secrets       the sops-encrypted Secrets, decrypted              after namespaces
<dir>         an app                                             after namespaces, its CRDs, its dependsOn
```

Each waits for its resources to be ready (`wait: true`): an app starts once what it depends on works (a webhook answers, a CRD exists). A missing sops Secret blocks `secrets` and the apps depending on it, not the whole cluster. The root is pruned: an app removed from the list is deleted, except what is never pruned (CRDs, apps with `prune: false`). The root and its GitRepository are themselves never pruned (`kustomize.toolkit.fluxcd.io/prune: disabled`): a commit removing them would make the root delete itself and every app. Deleted by hand (`kubectl delete`, a mistake), the root orphans its inventory (`deletionPolicy: Orphan`): the apps stay in place and keep reconciling, applying the directory of `fluxDir` again takes them back. Only the root: deleting the Kustomization of an app still deletes its resources.

```ts
import { CustomApp, FluxKustomizations, fluxApps } from "@vates/cdk8s-gitops";

// after the synth of the apps (fluxApps looks for their <dir>-crds/)
const app = new CustomApp({ outdir: "../cdk8s-dist/prod/fluxcd-git" });
new FluxKustomizations(app, "flux", {
  name: "fluxcd-config",
  url: "https://git.example.com/org/cluster.git",
  ref: { branch: "main" }, // or { semver: ">=1.0.0" }, { tag: "v1.2.3" }
  secretRef: "git-token", // credentials of the repository, created by hand
  distPath: "cdk8s-dist/prod",
  secretsPath: "cdk8s-secrets/prod", // optional
  fluxDir: "fluxcd-git",
  apps: fluxApps("../cdk8s-dist/prod", [
    { dir: "namespaces", prune: false },
    { dir: "cert-manager" },
    { dir: "grafana", dependsOn: ["cert-manager", "secrets"] },
    { dir: "cilium", prune: false, timeout: "15m0s" }
  ])
});
app.synth();
```

**A repository bootstrapped by `flux bootstrap`** already has its GitRepository and its root Kustomization (`flux-system`, often path `./`): `existingSource` uses them, no GitRepository nor root is generated (`name`, `url`, `ref`, `secretRef` and `fluxDir` are then not given). That root is not generated, hence not protected as above: give it `deletionPolicy: Orphan` yourself (a patch of `flux bootstrap`). The bootstrap Kustomization must apply the directory of this chart; with path `./`, a `kustomization.yaml` in the parent of the synthesized apps listing only the files of this chart keeps it from applying the apps themselves (Flux applies the `kustomization.yaml` of a directory instead of its files).

```ts
new FluxKustomizations(app, "flux", {
  existingSource: "flux-system",
  distPath: "cdk8s-dist/prod",
  apps: fluxApps("../cdk8s-dist/prod", APPS)
});
```

A `dependsOn` not in the list fails the synth. Defaults: namespace `flux-system`, `namespacesDir` `namespaces`, `sopsSecret` `sops-age` (the age private key of the cluster), timeout `5m0s`. Bootstrapping a cluster: install Flux, create the Secrets of `secretRef` and `sopsSecret`, apply the directory of `fluxDir` once.

**Recovery** from a bad state (a deleted Kustomization, a commit deleting too much, Flux gone) without replaying it: Flux applies a wrong desired state as faithfully as a right one, and a Kustomization left with a `deletionTimestamp` resumes its deletion (its inventory, as its `deletionPolicy` says) as soon as kustomize-controller is back. In this order:

1. Freeze: `flux suspend kustomization --all -n <namespace>` (it only patches `spec.suspend`: it works with the controllers down, before bringing them back).
2. Look for the deletion intents: `kubectl get kustomizations,helmreleases -A -o custom-columns=NAME:.metadata.name,DELETING:.metadata.deletionTimestamp`. A Kustomization being deleted cannot be saved: read its inventory (`.status.inventory`) and annotate what must stay `kustomize.toolkit.fluxcd.io/prune=disabled` before the controller comes back.
3. Fix the desired state in git first, and check that the synthesized directory holds everything that must exist.
4. Bring Flux back if needed, from that checkout: its CRDs and controllers (`kubectl apply --server-side`), the Secrets of `secretRef` and `sopsSecret` (not in git), then the directory of `fluxDir`, its Kustomizations suspended again right after.
5. Diff before applying: `flux diff kustomization <dir> --path <distPath>/<dir>`.
6. Resume the root first, then the apps one by one, their dependencies first, each one Ready before the next. An app whose inventory is doubtful: `prune: false` until it is Ready.
7. Recover the data from the lowest layer that kept it: the objects of `disablePrune`, the volumes (a `Retain` StorageClass), then the backups.

**Alerting on Flux**: its controllers have no metric of the Ready condition anymore; Flux documents kube-state-metrics instead. `fluxStateMetricsValues(resources)` are the values of the kube-state-metrics chart (e.g. the `kube-state-metrics` key of `victoria-metrics-k8s-stack`) adding `gotk_resource_info{customresource_kind, namespace, name, ready, reason, suspended}`, one series per resource of the kinds given, with the RBAC to list and watch them. `FLUX_RESOURCES` has the kinds of Flux at the storage versions of their CRDs; `fluxResourceProblems(resources, crds)` checks them with the CRDs of the project (a Flux upgrade moving to a new storage version would silently lose the metrics: put it in a test).

```ts
import { FLUX_RESOURCES, fluxStateMetricsValues } from "@vates/cdk8s-gitops";

const { Kustomization, GitRepository, HelmRelease } = FLUX_RESOURCES;
// values of victoria-metrics-k8s-stack
"kube-state-metrics": fluxStateMetricsValues([Kustomization, GitRepository, HelmRelease])
```

Then alert on it, e.g. `gotk_resource_info{ready!="True", reason!="DependencyNotReady", suspended!="true"}` for 20m (a deployment failing), `gotk_resource_info{suspended="true"}` for a day (a `flux suspend` left behind).

**Objects Flux never deletes**: `prune: false` on an app keeps everything of its directory; `disablePrune` keeps the objects of some kinds in every app, whatever the `prune` of their Kustomization: what holds data or whose deletion cascades (a database, a volume, a cluster). It sets `kustomize.toolkit.fluxcd.io/prune: disabled` on them, so neither a mistake in the code nor the deletion of their Kustomization deletes them; deleting one is done by hand, after removing it from the code. A kind is a group (`""` for the core group) and a kind, any version:

```ts
import { CustomApp, disablePrune, ObjectKind } from "@vates/cdk8s-gitops";

const KEPT: ObjectKind[] = [
  { group: "", kind: "PersistentVolumeClaim" },
  { group: "postgresql.cnpg.io", kind: "Cluster" },
  { group: "cluster.x-k8s.io", kind: "Cluster" }
];

const app = new CustomApp({ outdir: "../cdk8s-dist/prod/my-app" });
new MyApp(app, "my-app");
disablePrune(app, KEPT);
app.synth();
```

It does not stop a cascade from an object it does not cover (an operator deleting the volumes of its database): keep the parent.

**Jobs**: a Job is immutable, one changed by a new chart version (labels, image) fails the dry-run of its Kustomization, and every app depending on it is blocked. `forceJobs(app)` sets `kustomize.toolkit.fluxcd.io/force: enabled` (`FLUX_FORCE_ANNOTATION`) on every Job of the app: Flux deletes and recreates it.

```ts
disablePrune(app, KEPT);
forceJobs(app);
app.synth();
```

## Pod Security

The [Pod Security Standards](https://kubernetes.io/docs/concepts/security/pod-security-standards/) are enforced by the API server per namespace, by its labels (`pod-security.kubernetes.io/<mode>: <level>`): `privileged` (nothing checked), `baseline` (no host namespaces, `hostPath`, privileged container, added capability outside a short list…), `restricted` (also: non-root, no privilege escalation, `seccompProfile` `RuntimeDefault`, every capability dropped, a few volume types). A namespace without a label gets the default of the cluster: `privileged` in Kubernetes, `baseline` on Talos (`kube-system` exempted).

`podSecurityLabels(enforce, target = enforce)` are the labels of a namespace: `enforce` rejects a pod breaking it, `warn` and `audit` (`target`) only report it. `podSecurityProblems(objects, { defaultLevel, exemptNamespaces })` lists the pods of the manifests (Pod and the templates of the workloads) breaking the level of their namespace: the strictest of its labels, read from its `Namespace` in the manifests. In a test of the project, on an environment of the synthesized manifests (`readManifests`):

```ts
import { podSecurityProblems, readManifests } from "@vates/cdk8s-gitops";

test("every pod meets the Pod Security level of its namespace", () => {
  const objects = readManifests("../cdk8s-dist/prod");
  expect(podSecurityProblems(objects, { defaultLevel: "baseline", exemptNamespaces: ["kube-system"] })).toEqual([]);
});
```

Moving a namespace to a stricter level, without breaking it:

1. Ask the API server which running pods would break it (nothing is changed): `kubectl label --dry-run=server --overwrite ns <namespace> pod-security.kubernetes.io/enforce=<level>`. It also sees the pods an operator creates from a custom resource, which are not in the manifests: `podSecurityProblems` cannot check them.
2. `podSecurityLabels(<current>, <level>)`: the test checks the new level, fix what it lists; the API server warns about the others.
3. Once the dry-run reports nothing: `podSecurityLabels(<level>)`. `enforce` only checks the pods created afterwards: a pod breaking it would fail at its next creation (a rollout, a restart by its operator), not right away.

## Cilium upgrades

The [Cilium upgrade guide](https://docs.cilium.io/en/stable/operations/upgrade/) runs a pre-flight check before an upgrade: a DaemonSet pulls the images of the new version on every node (no `ErrImagePull` leaving a node without an agent in the middle of the rollout), a Deployment validates the CiliumNetworkPolicies against it. `ciliumPreflightMain` runs it on the upgrade PR, against the cluster of the current kubectl context: it shows the context and the two versions, asks for a confirmation (`--yes` not), applies the pre-flight objects, waits for them (as many ready pre-flight pods as Cilium pods), then deletes them whatever happens. Exit 1 on a failure: do not merge.

The project renders its own Cilium chart (its values: Talos, KubePrism, ...), with `CILIUM_PREFLIGHT_VALUES` added. Only the objects named `cilium-pre-flight*` are applied: the chart renders others whatever the values (a `GatewayClass`...), that the guide's apply then delete of the whole render would delete from the running Cilium. A render with other pre-flight objects (a new chart version) is refused.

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

## Configuration

The paths are relative to the cdk8s project (the working directory of the commands). A project changes them in the `cdk8s-gitops` field of its `package.json`; an unknown key fails.

| Key | Default | |
| --- | --- | --- |
| `chartsFile` | `charts.yaml` | |
| `vendorDir` | `vendor` | |
| `vendorConfigFile` | `src/config-vendor.ts` | |
| `helmValuesTypesDir` | `src/imports/helm-values` | emptied by `vendor` |
| `distDir` | `../cdk8s-dist` | all environments |
| `crdSourceDir` | `../cdk8s-dist/prod` | the environment whose `<app>-crds/` are imported and checked (kubeconform); a list when the environments have different apps (a CRD of several: the first one) |
| `cdk8sFile` | `cdk8s.yaml` | |
| `synthCommand` | `npm run synth` | run by `check-synth` |
| `secretsDir` | `src/secrets` | the code of the secrets, in clear (gitignored) |
| `encryptedSecretsDir` | `secrets` | the same, encrypted |
| `secretsDistDir` | `../cdk8s-secrets` | the encrypted Secrets, all environments |
| `compiledSecretsDir` | `lib/secrets` | `secretsDir` compiled by the build: synthesized by `secrets encrypt`, then deleted |
| `environmentsModule` | `lib/environments.js` | compiled module exporting `ENVIRONMENTS` |
| `versionsFile` | `src/versions.ts` | the versions set in code (`check-versions`, if it exists) |
| `renovateFile` | `../renovate.json` | its custom managers (`check-versions`) |
| `miseFile` | `../mise.toml` | its `kubectl` (`check-versions`, if pinned) |
| `chartsDir` | `src/charts` | the charts of the apps (`new`) |
| `namespacesFile` | `src/config.ts` | its `NAMESPACES` object (`new`) |
| `appRegistrations` | `APPS` of `src/main.ts` | where `new` adds an app (see [New app](#new-app)) |
| `ciSteps` | format, lint, test, the checks | the steps of `ci` (see [CI](#ci)) |

```json
{ "cdk8s-gitops": { "crdSourceDir": "../cdk8s-dist/dev" } }
```

## Roadmap

Extracted from the cdk8s GitOps repositories of Vates, where the rest of the tooling still lives:

- promotion of a commit to an environment (version tags).

## Development

```bash
mise run install   # npm ci
mise run ci        # format, lint, build, test (the tests render a local chart and encrypt: helm, sops, age)
```

## Releasing

1. In a pull request: the new version in `package.json` (`npm version <x.y.z> --no-git-tag-version`) and its entry in `CHANGELOG.md`.
2. Once merged, tag the merge commit: `git tag v<x.y.z> && git push origin v<x.y.z>`.
3. The `Publish` workflow checks that the tag is the version of `package.json`, runs the checks and publishes the package to npmjs.com with its [provenance](https://docs.npmjs.com/generating-provenance-statements), through [trusted publishing](https://docs.npmjs.com/trusted-publishers): npmjs trusts the workflow, no token. The first version only, before the package exists on npmjs: the Actions secret `NPM_TOKEN`, deleted once the trusted publisher is set (settings of the package on npmjs.com: GitHub Actions, `vatesfr/cdk8s-gitops`, `publish.yaml`).

## Contributing

Issues and pull requests are welcome: [CONTRIBUTING.md](CONTRIBUTING.md). A vulnerability: [SECURITY.md](SECURITY.md), not a public issue.

## License

[Apache-2.0](LICENSE)

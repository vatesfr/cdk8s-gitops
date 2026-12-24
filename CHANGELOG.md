# Changelog

## Unreleased

- `kubeconform` checks the `GitRepository` and the `Kustomization` of `FluxApps` without the network: their schemas (Flux 2.10.2) are shipped with the package, written beside the ones of the CRDs of the project (`2 schemas of the Flux kinds of cdk8s-gitops`). A project without the CRDs of Flux vendored downloaded them from the CRDs-catalog at every check, and a failed download (GitHub answering an error at times) failed its CI. A project vendoring the CRDs of Flux keeps its own (the versions of its cluster). Upgrading: nothing to change

## 0.35.1

- `XoTokensExporter` checks the tokens again: Xen Orchestra answers HTTP 404 to `/rest/v0/users/me` since its ACL v2 (it resolves `me` only on the routes requiring an authentication), and every check failed, `xo_token_valid` and `xo_token_expiration_timestamp_seconds` never exposed, `xo_token_check_success` 0. One request instead, `/rest/v0/users/me/authentication_tokens`: refused (HTTP 401), or the tokens of its user, with the expiration of the token. Its ConfigMap changes (its program): the exporter restarts once
- `XoTokensExporter`: the label `namespace` of its metrics is the namespace of the Secret again: its `VMServiceScrape` replaced it with the one of the pod of the exporter, the namespace of the Secret in `exported_namespace`, so that an alert said `victoria-metrics/<secret>`. Its endpoint has `honorLabels: true`. Upgrading: nothing to change (the series of the tokens get their `namespace` back, without `exported_namespace`)

## 0.35.0

- `XoTokensExporter`: whether Xen Orchestra accepts the tokens of the cluster (the Secrets of the provider vates, of the cloud controller manager and of the CSI driver), and when they expire, as metrics (`xo_token_valid`, `xo_token_expiration_timestamp_seconds`, `xo_token_check_success` by `namespace` and `secret`; `xo_tokens_last_check_timestamp_seconds`), for alerts before a token expires, and when one is refused: a token expired or revoked showed only when its consumer failed (the nodes of a rollout never initialized). Every hour, from the cluster, `get` on the Secrets named only; no credential exposed nor logged. Node runs its program from a ConfigMap, on the image of `PinnedImagesExporter`, with a `VMServiceScrape`

## 0.34.1

- A path of the configuration (the `cdk8s-gitops` field of `package.json`) with a trailing slash, `"distDir": "../cdk8s-dist/"`, protected nothing from the automerge: the protected path was `cdk8s-dist/`, which no file is under. The paths are read without their trailing slashes, and the automerge and the secrets check remove them too; an empty path fails
- The description of the task `upgrade` of `mise.toml` says all it brings up to date (the automerge job, `.vscode/`) and `--vscode`: `mise run upgrade` updates it
- `secrets check` reports a `.sops.yaml` that is not valid YAML among its errors: the check of the rules of `secrets age` ignored any error, not only a `.sops.yaml` it does not manage. The CRDs of an app moved to `<app>-crds/` no longer hide an error reading its directory, but its absence
- `FluxKustomizations`: a dependency an app declares that it gets anyway (`dependsOn: ["namespaces"]`, its `<dir>-crds`) is in its `dependsOn` once, no longer twice
- `vendor`: a source is downloaded beside its place (`<dest>.partial`), then moved there: an interrupted download (Helm, HTTP, git) left a partial chart or file the next run skipped, and `check-vendor` accepted. Two sources of `charts.yaml` going to the same place (the same repository twice, two URLs differing by their query) fail before any download: they downloaded in parallel there, each deleting what the other wrote. A failed download names its source. The constant of a source whose name starts with a digit (`1password`) starts with `_`: `1PASSWORD_CHART_DIR` was not valid TypeScript; the one of a URL with a dot in a directory (`v1.2/LICENSE`) keeps it whole
- `init` refuses a classic age or ssh key in `--age-recipient`, as `secrets age add` does, unless `--allow-classic`: it accepted them, and the `.sops.yaml` it wrote said "post-quantum keys only", and `secrets check` warned about it at once
- The automerge refuses a pull request of GitHub with 3000 files or 250 commits: the API lists no more, and the rest of the PR, a protected file or a commit of another author, was not seen. A server ignoring the page of a list fails after 100 pages, instead of the timeout of the job
- A manifest with a YAML syntax error fails the checks that read it (Pod Security, the Secrets the apps use, the namespaces, the schemas of the CRDs for kubeconform, the CRDs of a chart, the images of Cluster API), the file named: the YAML library only recorded the error, and the documents were read half, garbage in, the checks passing
- `check-synth` fails on a `distDir` holding the project (`.`, `..`), instead of deleting it before the synth

## 0.34.0

- The functions of `@vates/cdk8s-gitops/tooling` take their options in an object, no longer as positional booleans: `vendor(config, { force })`, `newApp(config, { name, chart, resource, format })`, `newSecret(config, { name, type, format })`, `decryptSecrets(project, { force, app })`, `listSecrets(project, { decrypt })`, `runCi(config, { skip, run })`, `generateHelmValuesTypes(chartDirs, outDir, { root })`. `encryptSecrets(project, true)` (prune as a boolean) is no longer accepted. The commands and the mise tasks are unchanged
- The functions of the secrets (`encryptSecrets`, `decryptSecrets`, `listSecrets`, `removeSecrets`, `reencryptSecrets`) take `sops` in their options, the interface `Sops` (decrypt, encrypt, update the keys, rotate): a script or a test gives another one, the sops of the machine by default
- What the functions of the tooling say as they go (a source vendored, a file removed, a step of the CI) goes to the `reporter` of their options, the console by default: a script keeps it with `collectingReporter()` instead of capturing the console

Upgrading: a script calling one of these functions passes its options in an object: `vendor(config, true)` → `vendor(config, { force: true })`, `newSecret(config, "x", "tls")` → `newSecret(config, { name: "x", type: "tls" })`, `decryptSecrets(config, true, "db")` → `decryptSecrets(config, { force: true, app: "db" })`, `listSecrets(config, false)` → `listSecrets(config, { decrypt: false })`, `encryptSecrets(config, true)` → `encryptSecrets(config, { prune: true })`, `newApp(config, options, false)` → `newApp(config, { ...options, format: false })`, `runCi(config, ["x"], run)` → `runCi(config, { skip: ["x"], run })`, `generateHelmValuesTypes(dirs, out, root)` → `generateHelmValuesTypes(dirs, out, { root })`.

## 0.33.1

- The `README.md` of `init`: the public key of a cluster added with `mise age-add --cluster`, then `mise secret-reencrypt`
- `secrets new` (`mise secret-new`) adds the name of the Secret to the `SECRETS` object of `src/config.ts` (`registry: "registry"`), and the Secret it writes is named from it (`name: SECRETS.registry`): the charts use it at once, a typo is a compile error. A project without `SECRETS` (`init` without sops, or older) keeps the name as a string
- `init` writes `.vscode/`: the extensions VS Code proposes (Prettier, ESLint, YAML for the schema of `charts.yaml`), Prettier on save for TypeScript, ESLint in `cdk8s/`, the TypeScript of the project, and the generated files read-only (`cdk8s-dist/`, `cdk8s/src/imports/`, `cdk8s/vendor/`, the encrypted secrets). `--no-vscode` leaves it out. In an existing project: `mise run upgrade --vscode` (or `npx cdk8s-gitops upgrade --vscode`) creates it; then `upgrade` adds what its files lack, the values of the project kept

## 0.33.0

- `secrets age` manages the age keys of `.sops.yaml`, until now edited by hand: `list` (the people and the clusters, what they decrypt, the files not encrypted for them yet, the key of this workstation), `add <name>=<key>...` (a person, in every rule), `add --cluster <env> <key>` (the key of a cluster, `fluxcd_<env>`, in the rule of its environment only, the rule added for a new environment; `--replace`; a `fluxcd_*` key is the cluster of the environment of its rule, whatever its name), `remove <name>...` (and what they could decrypt: the values to change), `rename <name> <new-name>`. They write `.sops.yaml` only, where it changes (its comments and layout kept), once sops loads it, and need no key: a newcomer adds their own key in a pull request. Post-quantum keys only, unless `--allow-classic`. A `.sops.yaml` not written as `init` writes it (a recipient instead of an alias, a rule for several environments, PGP or KMS keys) is refused, left to edit by hand
- `secrets reencrypt`: the encrypted files encrypted again for the keys of `.sops.yaml`, once for all the changes of `secrets age`, by someone whose key decrypts them, nothing in clear on the disk. A key added: the same data key (`sops updatekeys`), only the recipients change in the diff; a key removed: a new data key (`sops rotate`), which the key removed never had. `secrets check` now points to it for a file encrypted for other recipients
- `secrets check` fails on a `.sops.yaml` written as `secrets age` writes it with a person missing from a rule, or the key of a cluster in another rule than the one of its environment; it warns about a classic key and a key in no rule
- `init --age-recipient <name>=<key>`: the anchor of the key in `.sops.yaml`, `recipient_<n>` by default (`secrets age rename` names one afterwards)
- The tasks `age-ls`, `age-add`, `age-rm` (its argument completed with the keys of `.sops.yaml`) and `secret-reencrypt` of `mise.toml` (`upgrade` adds them)

## 0.32.0

- The types of the CRDs of a chart come from the vendored chart, no longer from a synth: `vendor` renders the CRDs of each Helm chart (`helm template --include-crds`, its default values) and of each file of `manifests`, one file each, next to the source (`<chart dir>.crds/<name>.yaml`, committed: a bump shows the changes of the CRDs), and `update-imports` imports them first, those of `<app>-crds/` after (a chart that does not render with its defaults, CRDs written in the code). A custom resource can be written as soon as its chart is in `charts.yaml`: the first synth failed on its missing types, which made `regenerate` run the synth twice. `mise regenerate` is vendor, import, synth, pin-images (`upgrade` updates the task). `check-vendor` fails on CRDs that are not those the source renders
- `crdValues` of a chart in `charts.yaml` (after `revision`): the values the chart needs to render its CRDs, such as cert-manager's `crds: { enabled: true }`. `vendor` renders the CRDs with them, and `Helm` merges them into the values of the chart, under those of the app: the CRDs deployed are the ones imported, declared once. `vendor` warns on a chart that does not render with its defaults and `crdValues`
- `Helm` renders the CRDs of the `crds/` directory of a chart (`--include-crds`), as `helm install` installs them: `helm template` left them out, without a warning (traefik, velero, kube-prometheus-stack: their CRDs were not deployed). `CustomApp` moves them to `<app>-crds/`. `includeCrds: false` leaves them out (another project installs them). In an existing project, the synth adds `<app>-crds/` for these charts: check it is wanted, or set `includeCrds: false`
- kubeconform validates the custom resources against the CRDs `vendor` renders too, deployed by the project or not
- In an existing project: after `upgrade`, `mise regenerate` writes the CRDs next to the charts and points `cdk8s.yaml` at them (the generated types are the same). For a chart whose CRDs are behind a value (cert-manager), move the value from the code to `crdValues`
- `check-namespaces`, a step of `ci` by default: it fails on a namespaced object of the manifests without `metadata.namespace`, which `helm template` leaves to the templates of a chart (the ServiceAccount of podinfo was not created in the namespace of its app, without an error). The scope of a kind: the APIs of Kubernetes, the CRDs of the project (deployed, rendered by `vendor`, `crdImports`, `capiComponents`), and `clusterScopedKinds` of the configuration for the cluster-scoped custom resources whose CRD another project installs (an unknown kind without a namespace fails). The fix is in the message: `applyChartNamespace` for a chart. A project whose `package.json` sets `ciSteps` adds `"check-namespaces"` to them
- `Helm` sets its `namespace` on the namespaced objects of the chart, as `helm install` does: `applyChartNamespace` is no longer needed (`mise new` never called it). Its kinds are known from the CRDs of the whole project too (rendered by `vendor`, `crdImports`, `capiComponents`): cert-manager's `ClusterIssuer` in another app needs no `clusterScoped`, kept for the CRDs of another project, with `clusterScopedKinds` of the configuration. `applyNamespace: false` leaves the objects as rendered. Calling `applyChartNamespace` too changes nothing (its `clusterScoped` added). In an existing project, the synth adds the namespace to the objects of a chart without `applyChartNamespace` that lacked one
- `fluxApps`: an app with a custom resource whose CRD another app of the environment deploys (its `<dir>-crds/`) depends on that app, without declaring it (`FluxApp.usesCrdsOf`): its CRDs, and its operator, whose webhook validates the resource. A `dependsOn: ["cert-manager"]` forgotten let the `Certificate` of an app be applied before cert-manager on a new cluster. The declared ones are kept, not duplicated
- `FluxKustomizations` fails on Kustomizations depending on each other (`a -> b -> a`), through a `dependsOn` or a custom resource: Flux would never apply them, without an error
- `update-imports` imports two CRDs of the same plural in two groups (`clusters` of CloudNativePG and of Cluster API): it kept the first one only, without a warning, and the other had no types. The generated files were already distinct (`clusters-postgresql.cnpg.io.ts`, `clusters-cluster.x-k8s.io.ts`)

## 0.31.0

- `secrets encrypt` (`mise sops`) deletes the code in clear once encrypted by default, as `--clean` did: the code of the secrets only exists in clear while it is changed (`mise unsops <app>`). `--keep` keeps it; `--clean` is still accepted. The message of `secrets new` says so. `encryptSecrets` is unchanged (`clean` false by default). The `sops` task of `mise.toml` takes `--keep` (`upgrade` updates it)
- `secrets list` (`mise secret-ls`): the code of the secrets, each app with whether it is in clear (compared with its encrypted code if the key decrypts it: the same, differing, never encrypted) and its Secrets of every environment with their keys (of `data` and `stringData`), read without a key. `--names`: the names of the apps only. `listSecrets`, `secretsTable`
- The tasks `sops`, `unsops` and `secret-rm` of `mise.toml` declare their arguments (a `usage` of mise): the shell completion of mise completes `mise unsops <TAB>` and `mise secret-rm <TAB>` with the apps (their encrypted code and the new ones, listed without node), `mise sops --<TAB>` with `--clean` and `--prune`. Their `run` reads the arguments (`$usage_name`...): mise no longer appends them. `upgrade` brings the tasks up to date, and adds `secret-ls`

## 0.30.0

- `secrets encrypt` (`mise sops`) decrypts the code of the secrets missing from `src/secrets/` (its `.sops` file there, no plain copy), synthesizes it with the rest, then deletes it: a secret can be changed alone, the others not in clear. It failed on their encrypted files ("Encrypted files with no plain source"). A plain file deleted by hand no longer deletes its secret, even with `--prune`: `secrets remove <app>` does. `--prune` deletes the encrypted Secrets the code no longer synthesizes only (an environment removed, a Secret renamed). `ProjectConfig.buildCommand`
- `secrets encrypt --clean` (`mise sops --clean`): the code in clear of `src/secrets/` deleted once encrypted, the files of an editor (swap, backup) kept with a warning. With the code not in clear decrypted for the synth, the code of the secrets only exists in clear while it is changed
- `secrets decrypt <app>` (`mise unsops <app>`): the code of this app only, and the files of `src/secrets/` it imports (relative imports)
- `secrets encrypt` builds the project itself (`buildCommand`, default `npm run build`), once: the `sops` task of `mise.toml` is `npx cdk8s-gitops secrets encrypt` (`upgrade` updates it), it was `npm run build && ...`, which failed on an app importing a file not in clear. `encryptSecrets(config, { prune, clean })`, a boolean still the option `prune`

## 0.29.0

- `fluxApps(distDir, apps, { secretsDir, externalSecrets })`: with the local directory of the encrypted Secrets of the environment (`../cdk8s-secrets/prod`), an app whose objects use one of these Secrets (`imagePullSecrets`, `secretKeyRef`, `envFrom`, a volume `secret` or `projected`, the `imagePullSecrets` of a ServiceAccount; in their namespace) depends on the Kustomization `secrets` without declaring it: a `dependsOn: ["secrets"]` forgotten let the app be applied before its Secret on a new cluster. `FluxApp.usesSecrets`. And the synth fails on a Secret used that nothing creates: neither `secretsDir`, nor a Secret of an app of the environment, nor the `secretName` of a `Certificate`, nor `externalSecrets` (`"<namespace>/<name>"`, what an operator or a person creates); `optional: true` references are not checked. It caught a Secret removed (`secrets remove`) while an app still used it, a name misspelled, a Secret in the wrong namespace: the pod failed in the cluster only. The `main.ts` of `init` passes them. In an existing project, add ``{ secretsDir: `../cdk8s-secrets/${env.name}`, externalSecrets: [] }`` to the call of `fluxApps`, and the Secrets the synth reports created outside the repository to `externalSecrets`; the `dependsOn: ["secrets"]` declared can then be removed (they are kept, not duplicated)
- `init`: the `.gitignore` of the project ignores `/lib/`, the output of `tsc`, and no longer `lib/`, which ignored a directory `src/lib/` of the code too (its files were not committed, and the CI of a clone failed). In an existing project, change `lib/` to `/lib/` in `cdk8s/.gitignore`, then commit the files of `src/lib/`

## 0.28.0

- A YAML or JSON file that a command cannot parse (`cdk8s.yaml`, `renovate.json`, `images.lock.yaml`, the `Chart.yaml`, `values.yaml` and `values.schema.json` of a vendored chart, the Docker config) is named in the error: only the error of the parser was printed
- `readManifests` fails on a directory that does not exist with `<dir>: no such directory`
- `secrets check` and the other commands read up to 256 MiB from git (`git ls-files` of a large repository): 1 MiB before, for some of them
- `secrets new`: a namespaces file (`namespacesFile`) that cannot be read, or without its `NAMESPACES` object, fails. The Secret was written in the namespace `default`, silently
- `new`, `secrets new`: an app whose key is a key of an object nested in `NAMESPACES` (`monitoring: { grafana: ... }`) is not taken for an app of `NAMESPACES`: `new grafana` did not add `grafana` to it (its chart, using `NAMESPACES.grafana`, did not compile), `secrets new grafana` referenced `NAMESPACES.grafana` too
- `vendor` and `update-imports` keep the comments of `charts.yaml`: they rewrote it without them. Its form is the same (the one the Renovate preset reads: block style, unquoted values, no blank line inside a section), the blank lines before a section kept
- `upgrade` finds the checkout of the automerge job with a YAML parser, no longer by the indentation of the lines; the rest of the workflow is still left as it was. An empty `with:` gets the `ref`, a `with:` in flow style (`{ ... }`) is to fix by hand
- The configuration has its `root` (`ProjectConfig.root`): the directory of `loadConfig(dir)`, `.` in `DEFAULT_CONFIG`. The commands as functions (`@vates/cdk8s-gitops/tooling`) read and write the project there, and run its commands (synth, Prettier, the steps of `ci`, git) there: a script can work on a project from any working directory, `vendor(loadConfig("cdk8s"))`. The paths it prints and writes in the files (`cdk8s.yaml`, the module of the vendored sources, the banners of the types of the Helm values) stay relative to the project. `projectPath(config, file)`: a path of the configuration from the working directory. `secrets encrypt` synthesizes the Secrets with the lock of the images of the project at its root, and encrypts with the `.sops.yaml` of the repository of the project, not the one sops finds from the working directory. The secrets commands print (and `removeSecrets` returns) the paths relative to the project
- `PinnedImagesExporter`: `intervalSeconds` that is not a whole number of seconds fails at the synth, and the program fails at its start on an `INTERVAL_SECONDS`, `PORT` or `START_DELAY_SECONDS` that is not a number: it checked the images every millisecond. Its ConfigMap changes (its program): the exporter restarts once
- `cdk8s-gitops` checks the arguments of every command: an unknown option (`vendor --frce`, `secrets check --stagd`), an option without its value (`ci --skip`), an argument too many (`check-synth x`, `new a b`) fail, with the usage of the command. Most commands ignored them, and ran. An option takes its value as `--skip a` or `--skip=a`; `ci --skip` can be repeated. `init --no-gitea` is still accepted, an alias of `--no-ci`
- `cdk8s-gitops`, `cdk8s-gitops-automerge`: exit codes 0 ok, 1 a failed check or command, 2 a usage error (an unknown command or option, a missing or extra argument), which exited 1 as a failed check. `help`, `--help` or no command print the usage on stdout (it was stderr), as `cdk8s-gitops-automerge --help`. Every error is printed as `ERROR: <message>`: a failed command printed its message alone, `secrets check` its files alone; `secrets check --staged` prints `ERROR: <file>...` then `Commit refused: ...`
- The JSON Schema of `charts.yaml` is shipped with the package, `charts.schema.json` (`@vates/cdk8s-gitops/charts.schema.json`): an editor with the YAML language server (the YAML extension of VS Code...) completes its sections and their keys, and shows most errors as they are typed (an unknown key, a missing value, a version not quoted, a name or a URL of the wrong form). The `charts.yaml` of `init` points to it on its first line. The checks of the commands are the same, from the same spec
- `loadChartsYaml` (and every command reading `charts.yaml`) names the file not found as given: it said `charts.yaml not found at <path>`, whatever the file
- `vendor` and `check-vendor` fail on the `<file>.source` of a file vendored from a URL that cannot be read (not a missing one: the file is not vendored). `vendor` downloaded the file again, `check-vendor` reported it not vendored
- `KubeObject`: a Kubernetes object of the manifests, `apiVersion`, `kind`, `metadata` (`name`, `namespace`, `labels`, `annotations`) typed, the rest `unknown`. What `podSecurityProblems`, `fluxResourceProblems`, `preflightObjects`, `runCiliumPreflight` and `ciliumPreflightMain` take (`any` before), and `preflightObjects` returns. `readManifests` still returns `any[]`
- `fluxStateMetricsValues` returns `FluxStateMetricsValues`, its type named (the same, inferred in the declaration before). `Helm` without the type of its values: `Record<string, unknown>` (`{ [key: string]: any }` before)
- `FLUX_PRUNE_ANNOTATION`, the name of `PRUNE_ANNOTATION` next to `FLUX_FORCE_ANNOTATION`: `PRUNE_ANNOTATION` is deprecated, the same value
- The constructs expose the objects they create, for a patch (`addJsonPatch`): `SharedSecret.secrets` (and `RegistryPullSecret`), `FluxKustomizations.gitRepository`, `.rootKustomization` and `.kustomizations` (by name), the objects of `PinnedImagesExporter` (`.deployment`, `.configMap`...). Their manifests are the same
- `FluxKustomizationsProps` takes the `ChartProps` of cdk8s, as `NamespacesProps`: `labels` on every object of the chart; its `namespace` is the one of its objects, as before
- `HELM_API_VERSIONS`, `CILIUM_PREFLIGHT_VALUES` and `CapiComponents.fetchConfig` are readonly in their types
- `@vates/cdk8s-gitops/tooling`: `isPlatform`, `isSecretType`, and `MergeStyle` with `MERGE_STYLES` and `isMergeStyle`. `AutomergeOptions.style` and the `style` of `ForgeApi.merge` are a `MergeStyle` (`string` before), `PullRequest.state` is `"open" | "closed"`, the arrays of `CiResult` are readonly
- `cdk8s-gitops-automerge --style` other than `merge`, `squash`, `rebase`, `rebase-merge` or `fast-forward-only` fails before asking the forge (exit 1), as an unknown `--platform`: the forge refused it at the merge, and `--dry-run` passed
- `loadConfig` (every command) checks the type of each value of the `cdk8s-gitops` field of `package.json`, as its keys: a string, `crdSourceDir` a string or an array of strings, `appRegistrations` an array of `{ file, array, entry }`, `ciSteps` an array of names and `{ name, run }`. `"cdk8s-gitops.crdSourceDir" is not a string or an array of strings`: a value of another type failed later, in the command reading it, or not at all
- `checkImages` (`@vates/cdk8s-gitops/tooling`) is deprecated: `checkProjectImages` is what `check-images` runs, the vendored images of Cluster API and the lock of the images included
- `kubeconform` fails on a CustomResourceDefinition without `spec.group` or `spec.names.kind` with its name and its file (a `TypeError` of node before). `update-imports`, `check-vendor`, `new` and `secrets new` fail on a `cdk8s.yaml` that is not a map, or whose `importDirectory` is not a string or `imports` not an array of strings, naming the file

Upgrading: nothing to change, but a script building a `ProjectConfig` without `DEFAULT_CONFIG` nor `loadConfig`: it adds `root` (`"."`: the working directory, as before). An object literal given to `podSecurityProblems`, `fluxResourceProblems` or the Cilium pre-flight check (a test) needs its `apiVersion`. `PRUNE_ANNOTATION`: `FLUX_PRUNE_ANNOTATION` (the old name still works). Code changing `HELM_API_VERSIONS` or `CILIUM_PREFLIGHT_VALUES` in place, or giving `HELM_API_VERSIONS` where a `string[]` is expected, copies it (`[...HELM_API_VERSIONS]`). A script calling `automerge` with a `style` typed `string` narrows it (`isMergeStyle`, or `"merge" as const` for a literal), as an implementation of `ForgeApi` its `merge`. A script calling `checkImages(distDir)` calls `checkProjectImages(config)`. A script or task passing `cdk8s-gitops` an option it does not take (ignored before) fails: remove it; one telling a usage error by its exit code reads 2, not 1. For the completion and the errors of `charts.yaml` in an editor, its first line: `# yaml-language-server: $schema=node_modules/@vates/cdk8s-gitops/charts.schema.json` (the path from the directory of `charts.yaml`, `cdk8s/`, to the installed package; `vendor` keeps the comment).

## 0.27.2

- `secrets encrypt` encrypts every changed file before writing any: when sops failed on a file (a creation rule, a key), the files encrypted before it were written, the encrypted code of the secrets and their encrypted manifests out of sync. The orphans are deleted once everything is encrypted too
- `applyChartNamespace` sets no namespace on a cluster-scoped object: it knew 8 kinds, and set one on the others (`ValidatingWebhookConfiguration`, `MutatingWebhookConfiguration`, `APIService`, `IngressClass`, `CSIDriver`, `RuntimeClass`, `ValidatingAdmissionPolicy`...), and on the cluster-scoped custom resources (`ClusterIssuer`, `GatewayClass`...). It knows the cluster-scoped kinds of the APIs of Kubernetes, the scope of the custom resources whose CRD the app renders, and `clusterScoped` (`ChartNamespaceOptions`) for a CRD installed by another project. It sets the namespace at the synth (cdk8s validates the constructs first), when every CRD of the app is there: a `toJson()` of an object before the synth has no namespace yet

Upgrading: synthesize and check the diff: the namespace leaves the cluster-scoped objects of the charts. A custom resource whose CRD is not in the app: `applyChartNamespace(helm, "<namespace>", { clusterScoped: ["<Kind>"] })`.

## 0.27.1

- Renovate preset: a dashboard pinned to a commit (`dashboards:` of `charts.yaml`) follows the default branch of its repository (`HEAD`), not `master`: on a repository whose default branch is `main` (`fluxcd/flux2-monitoring-example`, `adinhodovic/blackbox-exporter-mixin`), Renovate failed with "Could not determine new digest for update" and never bumped it

Upgrading: nothing to change.

## 0.27.0

- `upgrade` makes the `automerge` job of the CI workflow (`.gitea/workflows/ci.yaml`, `.github/workflows/ci.yaml`) check out the base branch: it adds `ref: ${{ github.base_ref }}` under `with:` of its `actions/checkout` step, the fix of 0.26.0 that was only in the CHANGELOG. `upgrade --check` fails without it; a `ref` of another value fails `upgrade`, to fix by hand

- `cdk8s-gitops-automerge` merges a pull request whose manifests change only by the version of their chart in the `helm.sh/chart` label of their objects (`metadata.labels`): a bump of a Helm chart rendering the same objects, which changes every manifest of the chart by this label and needed a review. Not a label of the pods of a template (it restarts them), nor a selector, nor a new, deleted or renamed manifest. The manifests are read through the API of the forge (`/raw` on Gitea, `/contents` and `/compare` on GitHub), only when they are all that keeps the pull request from being merged
- `ForgeApi` (`@vates/cdk8s-gitops/tooling`) has `mergeBase` and `fileAt`: an implementation of its own needs them

Upgrading: nothing to change (Renovate runs `upgrade` in the pull request of the bump: it changes the workflow if needed, reviewed before the merge).

## 0.26.0

- The automerge job that `init` writes checks out the base branch (`ref: ${{ github.base_ref }}`), not the pull request: the token that can merge never runs the code of the pull request. Before, a pull request bumping `@vates/cdk8s-gitops` ran its new version of `cdk8s-gitops-automerge` with the token, and one changing the `cdk8s-gitops` field of `package.json` changed the protected paths it was checked against. The pull request is only read through the API of the forge
- `check-images`, `pin-images`, `cdk8s-gitops-automerge`, `PinnedImagesExporter`: every HTTP request fails after 30 seconds without an answer (`REQUEST_TIMEOUT_MS`, `API_TIMEOUT_MS`): a registry or a forge that did not answer hung the CI, or a check of the exporter, until the timeout of the runner
- `vendor` fails on a path of a `gitRepositories` entry (`paths`, `charts`) that is not in the repository at its revision: it was skipped, silently, and a path added to an entry already vendored was not vendored until `--force`. When a download fails, the others end, then `vendor` fails with all the errors, its module of the paths and the rest of the vendor directory as they were
- `vendor` deletes everything of the vendor directory that `charts.yaml` does not declare: a Helm chart, a Git repository or a URL removed, a path removed from a Git repository, a file put there by hand (the entries starting with `.` aside). It deleted only the old revisions of a Helm chart still declared and the sources of the URL sections; the others stayed in git forever. `check-vendor` fails on them. `vendor` refuses a `vendorDir` the project is in
- `CustomApp` reads its project once, from `CustomAppProps.projectDir` (default: the working directory, as before): its configuration, the lock of the images and, for its `Helm` charts, the `k8sApiVersion` of `charts.yaml`, which each `Helm` read again from the working directory. A `Helm` in another `App` reads the working directory, as before
- `@vates/cdk8s-gitops/tooling`: the commands as functions (`vendor`, `checkVendor`, `pinImages`, `runCi`, `init`, the secrets, `automerge`...), with `loadConfig` and `loadChartsYaml`. The main entry point is what the code of a project imports, the constructs and the helpers of its tests, and its modules import none of the tooling (a rule of ESLint): it no longer exports the tooling, and the synth no longer loads it. `pinImages`, `checkPinned`, `checkProjectImages` in their own module

Upgrading:

- With the automerge: in the `automerge` job of the CI workflow (`.gitea/workflows/ci.yaml` or `.github/workflows/ci.yaml`), add `ref: ${{ github.base_ref }}` under `with:` of its `actions/checkout` step. `upgrade` does not change the workflows
- `check-vendor` may now fail on what the vendor directory has that `charts.yaml` does not declare: run `mise run import` (or `npx cdk8s-gitops vendor` in `cdk8s/`) and commit the deletions, after a look at them. `vendor` fails on a path of a Git repository that does not exist: fix it in `charts.yaml`
- A script importing a command from `@vates/cdk8s-gitops` (`vendor`, `checkVendor`...) imports it from `@vates/cdk8s-gitops/tooling`. The code generated by `init` and `new` imports only constructs: nothing to change

## 0.25.1

- `PinnedImagesExporter`: an image in `error` is checked again in the same check (3 times, one minute apart), and the first check waits 10 seconds: its first requests, before the network of the new pod was ready, left images in `error` until the next check, 6 hours later. Its log tells why an image is not `ok`
- `check-images`, `pin-images`: a registry that cannot be reached says why (the network error `fetch` hides behind "fetch failed")

Upgrading: nothing to change (the exporter restarts with its new program).

## 0.25.0

- `PinnedImagesExporter`: the status of the images the cluster runs pinned by digest, as metrics (`pinned_image_status{image, status}`: `ok`, `moved`, `missing`, `error`; `pinned_images_check_success`, `pinned_images_last_check_timestamp_seconds`), for alerts: a tag pushed again (the cluster keeps the digest, someone must know) or a digest deleted from its registry (the next pod on a new node cannot start). From the cluster, its pods listed every few hours, no git nor CI. Node runs its program from a ConfigMap on the official image of Node (`PINNED_IMAGES_EXPORTER_IMAGE`), a `VMServiceScrape` for VictoriaMetrics
- The registry client of `check-images` in its own module, shared with the exporter (`parseImageRef`, `manifestDigest`, `bearerChallenge` still exported by `check-images`); `manifestDigest` tells a manifest not found (`notFound`)
- `check-images` with the lock of `pin-images`: fails on the `image: { tag }` of a custom resource without its `repository` (the VMAgent and VMSingle of victoria-metrics-k8s-stack: the operator adds its default repository). Its image is not in the manifests, so it was not pinned, silently. `tagOnlyImages`

Upgrading: a project with the lock whose `check-images` now fails writes the repository of these images (the default of the operator: the same image), then `mise pin-images`.

## 0.24.1

- `upgrade` also sets the tag of the Renovate preset in `renovate.json` to the installed version (the rest of the file unchanged): after a bump by hand, `check-versions` failed until it was edited. Renovate bumps it itself with the package

Upgrading: nothing to change (`mise run upgrade` updates the description of its task).

## 0.24.0

- `pin-images [--init] [--refresh]` (the mise task `pin-images`, run last by `regenerate`): the images pinned by digest. The lock `images.lock.yaml` (`imagesLockFile`, committed) maps each image of the manifests and of the vendored components of Cluster API to the digest of its manifest, asked to its registry; `CustomApp` (a cdk8s resolver, `ImagePinResolver`) and `CapiComponents` write `<image>@<digest>`, offline. An image of the lock keeps its digest until `--refresh`: a tag pushed again changes nothing. Without the lock file nothing is pinned (`--init` creates it)
- `check-images`: with the lock, fails on an image not pinned by it or no longer used, checks the digests, warns when a tag of the lock points to another image. Also checks the images of the components of Cluster API
- `CustomApp` takes `CustomAppProps.imageLock` (default: the lock file of the project; `null`: nothing pinned)

Upgrading: `mise run upgrade` (the task `pin-images`, `regenerate` running it). To pin the images: `npx cdk8s-gitops pin-images --init` in `cdk8s/` after a synth (needs the credentials of private registries, as `check-images`), commit `images.lock.yaml` with the manifests. Every workload is rolled out once (its image changes).

## 0.23.0

- `vendor` also downloads the `metadata.yaml` of the release of each `capiComponents` (next to its components, `capi/<name>.metadata.yaml`), checked by `check-vendor`, ignored by `update-imports`. The vendor config module has their constants: `<NAME>_COMPONENTS`, `<NAME>_METADATA`
- `CapiComponents`: a Cluster API provider installed by cluster-api-operator from the vendored files, the ConfigMap of its `fetchConfig.selector` (compressed when large: the core of Cluster API), instead of the URL of the release downloaded at install time. `CAPI_VERSION_LABEL`, `CAPI_COMPRESSED_ANNOTATION`, `CAPI_COMPRESS_ABOVE`

Upgrading: a project with `capiComponents` runs `mise run import` (or `npx cdk8s-gitops vendor`): the metadata vendored, the new constants in the vendor config module; `check-vendor` fails until then. Then, if it wants, its providers from `CapiComponents` (docs/project.md, "Cluster API providers from git").

## 0.22.0

- The tasks of the `mise.toml` of `init` depend on `install`, which runs `npm ci` only when `package.json` or `package-lock.json` is newer than `node_modules` (`sources`, `outputs`): after a pull bumping this package, `mise sops` or `mise synth` ran with the old version of `node_modules` (a type not exported, a check of another version). Not `dependances` (`npm install` itself)
- `upgrade [--check]` (the mise task `upgrade`): brings the tasks of `mise.toml` up to date with the installed version, the tasks `init` writes rewritten, those missing added; the tools, the other tasks and the comments kept. A task of `init` changed by hand is overwritten. `--check` writes nothing, fails if one is not up to date
- Renovate preset: a bump of this package runs `mise run upgrade` in its pull request (`mise.toml` committed with it). `init` allows the command in the Renovate workflow (`RENOVATE_ALLOWED_COMMANDS`)

Upgrading: once, by hand (the task `upgrade` does not exist yet): `npx cdk8s-gitops upgrade` in `cdk8s/`, after the bump, and commit `mise.toml`. Then add `"^mise run upgrade$"` to `RENOVATE_ALLOWED_COMMANDS` of the Renovate workflow, else its pull requests of this package fail their post-upgrade command.

## 0.21.0

- `FluxApp.healthCheckExprs`: the health checks in CEL of the Kustomization of an app (`healthCheckExprs` of Flux), for the custom resources whose conditions kstatus does not read (only `Reconciling` and `Stalled`): `wait: true` found them ready once applied, e.g. the `Cluster` of Cluster API with a dead node. `conditionHealthCheck(apiVersion, kind, condition)`: ready when a condition is `True`. `HealthCheckExpr`

Upgrading: nothing to change.

## 0.20.1

- Renovate preset: its tag in `extends` is no longer bumped alone by the built-in manager of Renovate for presets (`renovate-config`, branch `renovate/vatesfr-cdk8s-gitops-*`), before the package (a tag has no release date, so no release age): `check-versions` failed. It is bumped with the package, in its PR, by the custom manager of the preset

Upgrading: nothing to change. Until then, close without merging a pull request `renovate/vatesfr-cdk8s-gitops-*` (the tag of the preset alone): Renovate does not propose a closed version again.

## 0.20.0

- `secrets remove <app>` (the `mise secret-rm` task of `init`): deletes the secrets of an app, its code (in clear, encrypted, its example) and its Secrets of every environment. No key needed: it runs where the private keys are not. Removing them meant `unsops`, deleting the file, `sops --prune`, on a workstation with a key. `removeSecrets`
- `secrets decrypt` deletes the plain files whose encrypted file a commit deleted, when they are its last version (decrypted from the git history): otherwise the next `encrypt` of another workstation brought the secrets back. A version changed since is kept, with a warning; a file never encrypted is left alone
- `secrets check --staged` (the pre-commit hook): a commit with encrypted files fails if `encrypt` wrote another one left out of it (untracked, changed or deleted, not staged). The code of an app (`secrets/<app>.ts.sops`) committed without its Secrets (`cdk8s-secrets/<env>/<app>/`) passed the CI, and the cluster never got them: a Job waiting for its image pull Secret

Upgrading: add the task `secret-rm` to `mise.toml`, as `init` writes it:

```toml
[tasks.secret-rm]
description = "Delete the secrets of an app <name>: its code in src/secrets/, secrets/ and src/secrets.example/, its Secrets in ../cdk8s-secrets/ (no key needed)"
run = "npx cdk8s-gitops secrets remove"
```

## 0.19.0

- `secrets new [<type>] <app>` (the `mise secret-new` task of `init`): the file of the secrets of an app in `src/secrets/`, a copy of its example `src/secrets.example/<app>.ts`, else a Secret in the namespace of the app written to both, of a type of `kubectl create secret`: `generic` (the default), `docker-registry` (`RegistryPullSecret`), `tls`. Nothing written if the app already has secrets, in clear or encrypted. Copying a file by hand from another project kept its names, which did not compile. `newSecret`, `SECRET_TYPES`, `SecretType`
- The end-to-end test creates its secrets with `mise secret-new`
- `docs/secrets.md`: the workflow (add, change, remove the secrets of an app, after a pull), reading a secret (the code, a deployed manifest, the cluster), adding or removing a recipient. Linked from the Getting started, the commands, and the `README.md` that `init` writes

## 0.18.0

- The public API is what `src/index.ts` exports, listed in the API reference of `docs/README.md`: the helpers of the commands are no longer exported (`toKey`, `vendorPaths`, `kubeconformArgs`, `resourceFileName`, `moveCrds`, `parseInitArgs`...), and `package.json` `exports` forbids importing a module of `lib/` (`@vates/cdk8s-gitops/lib/vendor`): `@vates/cdk8s-gitops`, `@vates/cdk8s-gitops/renovate-preset.json` and `@vates/cdk8s-gitops/package.json` only. `loadHelmValues` (unused, `values/<name>.yaml`) is removed
- `charts.yaml` is checked by every command that reads it (`chartsConfigErrors`): an unknown key (a typo, ignored until now, with the key it is close to), a missing value, a number where YAML needs a quoted string (`k8sApiVersion: 1.30` is `1.3`), a `name` that is not a file name, a URL that is not one, a source named twice in its section (the second overwrote the first in the vendor directory). `httpURLs` documented
- `Namespaces`: the namespaces of the apps, labeled with their Pod Security level (`podSecurity`, `defaultPodSecurity`, `false` for no label) and only on their clusters (`clusters`, `cluster`), the chart every project copied (`src/charts/namespaces.ts`). `init` uses it, and no longer writes `src/charts/namespaces.ts` nor `test/namespaces.test.ts`; `src/config.ts` imports `PodSecurity`. `PodSecurity`, `DEFAULT_POD_SECURITY`
- An end-to-end test of the Getting started in the CI (`mise run e2e`): `init`, the package as npm packs it, a Helm chart, a secret, the CI of the project

Upgrading: a project importing a name no longer exported, or a module of `lib/`, opens an issue for what it needs. A `charts.yaml` that `vendor` accepted may now fail: the error says what to fix. A project may replace its `src/charts/namespaces.ts` by `Namespaces` (its synth does not change), as `init` does: the `build` of the app `namespaces` in `src/main.ts`.

## 0.17.1

- `Helm`: renders with `--skip-tests`. The Pods of `helm test` (podinfo, many charts) were synthesized, so deployed, and their random names made every synth differ: `check-synth` always failed. The synth of a project changes if one of its charts has tests: they disappear
- `init`, Getting started: on GitHub, the token of Renovate needs write on commit statuses (it was read): Renovate sets its `renovate/stability-days` status, and aborts with "Repository has changed during renovation" without it
- `check-synth`: compares with the git index, so what is staged counts. A new repository failed before its first commit, as `init` told to run `mise ci` first; `init` now prints `git add -A`, `mise ci`, `git commit`. In a CI (a clean checkout), nothing changes

## 0.17.0

Public: the repository is https://github.com/vatesfr/cdk8s-gitops, the package on npmjs.com (`npm install @vates/cdk8s-gitops`, no registry nor token).

- `renovate-preset.json`: extended as `github>vatesfr/cdk8s-gitops:renovate-preset#v<version>` (Renovate reads it from github.com, whatever the platform of the project). The package is looked up on npmjs. It is no longer exempted from `minimumReleaseAge`: a compromised release would run in the CI of every project
- `init`: nothing of Vates in the files of a new repository. The Gitea instance of Renovate is the one of the git URL (`--gitea-url` otherwise), its bot `renovate-bot` (`--bot`) with the git email `renovate@<host>` (`--bot-email`), passed to the automerge. No `.npmrc` nor `NPM_TOKEN`. `renovate.json` without timezone (UTC). `giteaUrlOf`, `DEFAULT_BOT`, `PACKAGE_REPOSITORY_URL`, `RENOVATE_PRESET`
- `cdk8s-gitops-automerge`: `--author-email` is required (it was `renovate@vates.tech`)
- GitHub: `init --platform github` (the default for a `github.com` URL) writes the CI and Renovate for GitHub Actions in `.github/workflows/`: Renovate on the platform (`github.api_url`, no github.com token apart), one run at a time, `permissions: contents: read`. `--bot` and `--bot-email` are required there (a machine account or a GitHub App, `<app>[bot]`): `renovate-bot` is an account of its own on GitHub. `cdk8s-gitops-automerge --platform github` merges through the GitHub API (at the checked commit, `--style` its merge method), then deletes the branch. `--no-ci` replaces `--no-gitea` (still accepted). `platformOf`, `forgeApi`, `ForgeApi`, `GitHubApi`, `PLATFORMS`

Upgrading a project from 0.16 (the registry of git.vates.tech): remove the `@vates:registry` line of `cdk8s/.npmrc` and the `NPM_TOKEN` steps of the workflows (and its `hostRules` entry), extend `github>vatesfr/cdk8s-gitops:renovate-preset#v0.17.0`, pass `--author-email` to `cdk8s-gitops-automerge`. `InitOptions`: `gitea` becomes `ci`, with `platform`.

## 0.16.0

- `cdk8s-gitops-automerge`: the CI merges a Renovate PR that deploys nothing once its checks passed (Gitea API): a PR of the bot, of its commits only, at the commit the CI checked, that changes neither the manifests nor the Secrets deployed, nor the encrypted secrets, `renovate.json`, `.gitea/`, `.github/`, `.sops.yaml`; else it prints why. A command of its own loading no package (it has a token that can merge). `--dispatch <workflow>`: once merged, Renovate run again, which rebases the other PRs, merged in turn. `init` writes its job in the CI with Renovate. `automerge`, `automergeRefusals`, `protectedPaths`, `GiteaApi`. From internal-it-kubernetes-2
- `renovate-preset.json`: a PR behind its base branch is rebased (`rebaseWhen: behind-base-branch`), its output regenerated: the CI checks what the merge gives

## 0.15.0

- `ciliumPreflightMain(render)`: the pre-flight check of the Cilium upgrade guide on the cluster of the current kubectl context, before merging an upgrade PR (`mise cilium-preflight` of a project): the new images pulled on every node, the CiliumNetworkPolicies validated, the objects deleted whatever happens. Only the `cilium-pre-flight*` objects of the render are applied (`preflightObjects`), the render of the project with `CILIUM_PREFLIGHT_VALUES`. `runCiliumPreflight`, `KUBECTL`. From internal-it-kubernetes-2

## 0.14.0

- `cdk8s-gitops init`: the files of a minimal project at the root of a new repository, passing its CI once synthesized: `cdk8s/` (one environment, the namespaces app, the Flux Kustomizations of the cluster, `APPS` for `new`, the tests of the Pod Security levels), and each optional: mise (`--no-mise`), the CI and Renovate of Gitea Actions (`--no-gitea`, `--no-renovate`), sops (`--age-recipient`, `--no-sops`), the pre-commit hook (`--no-hooks`). Nothing overwritten. `init`, `initFiles`, `parseInitArgs`, `k8sApiVersion`
- `init --cluster <name>` (once per cluster): several clusters in one repository, an environment each (`cdk8s-dist/<cluster>/`, `cdk8s-secrets/<cluster>/` and its rule in `.sops.yaml`, its Flux), an app on every cluster or on the ones of its `clusters`, its namespace on the ones of `NAMESPACE_CLUSTERS`; a test of the project checks that each cluster has the namespaces of its apps
- `crdSourceDir` may list several environments (a project whose clusters have different apps): `update-imports` and `kubeconform` take the CRDs of each, a CRD of several once. `crdSourceDirs`
- `new`: the Deployment of plain resources meets the Pod Security level `restricted` (the non-root nginx on 8080, `securityContext`): it broke the default level of a namespace
- `secrets check --staged`: no git error printed without a `.sops.yaml` (a project without sops)
- `secrets check`: a post-quantum age private key (`AGE-SECRET-KEY-PQ-1...`, `age-keygen -pq`) is found too, it went unnoticed. README, `init`: post-quantum keys for the recipients of `.sops.yaml`

## 0.13.0

- `podSecurityLabels(enforce, target)`: the Pod Security labels of a namespace, `target` reported (`warn`, `audit`) before being enforced. `podSecurityProblems(objects, { defaultLevel, exemptNamespaces })`: the pods of the manifests breaking the `baseline` or `restricted` level of their namespace (the strictest of its labels), for a test of the project; `readManifests(dir)`. README: moving a namespace to a stricter level (dry-run, warn, enforce)

## 0.12.0

- `renovate-preset.json`: a version is proposed once it is 3 days old (`minimumReleaseAge`), a compromised release being usually withdrawn within days; not delayed: `@vates/cdk8s-gitops` and the images of `git.vates.tech`, and what has no release date (`timestamp-optional`: the images and OCI charts outside Docker Hub, the dashboards pinned to a commit, held forever otherwise). `osvVulnerabilityAlerts`: a `[SECURITY]` PR right away for a vulnerable package. README: what to check before forcing a critical fix

## 0.11.0

- `fluxStateMetricsValues(resources)`: the values of the kube-state-metrics chart adding `gotk_resource_info` (`FLUX_STATE_METRIC`: the Ready condition, its reason and `spec.suspend` of each Flux resource), for the alerts of a deployment that fails. `FLUX_RESOURCES`: the kinds of Flux at the storage versions of their CRDs; `fluxResourceProblems(resources, crds)` checks them with the CRDs of a project. From internal-it-kubernetes-2

## 0.10.0

- `FluxKustomizations`: the root Kustomization and its GitRepository are never pruned (`kustomize.toolkit.fluxcd.io/prune: disabled`), and the root orphans its inventory when deleted (`deletionPolicy: Orphan`). A commit removing them made the root delete itself and every app; a `kubectl delete` of the root deleted every Kustomization and their resources (the GitOps meltdown of KubeCon: 39 clusters). The Kustomizations of the apps are unchanged. The synth of a project changes: these three lines of its root. README: the recovery procedure

## 0.9.1

- `vendor`: the files of a source removed from `charts.yaml` (`capiComponents`, `manifests`, `crdImports`, `dashboards`, `rules`) are deleted, and the directory of a section removed with it: they stayed, `check-vendor` failing until deleted by hand. `undeclaredUrlFiles`, `urlSourceKinds`
- `update-imports`: the types of an import no longer in `cdk8s.yaml` (a CRD no longer rendered or vendored) are deleted from its import directory, which `cdk8s import` never does; `check-vendor` fails on the ones left. `staleImportFiles`

## 0.9.0

- `cdk8s-gitops ci [--skip <step>,...]`: the checks of the project, the steps of `ciSteps` in order (a command of cdk8s-gitops, or `{ name, run }`: a shell command of the project), every one even after a failure, then a summary. One list for the CI and `mise ci`; a group of the log per step in GitHub or Gitea Actions. `runCi`, `resolveCiSteps`, `ciSummary`, `CI_COMMANDS`
- `renovate-preset.json`, published with the package: the Renovate configuration of a project (`extends: ["local>vates/cdk8s-gitops:renovate-preset#v<version>"]`): a custom manager per section of `charts.yaml` (each source read in its section only, with its `depType`), the versions of `src/versions.ts`, the output regenerated in the PR, commit scopes, kubectl patches only, the TypeScript tooling. The tag of the preset is bumped with the package, in the same PR
- `check-versions`: the tag of the preset that `renovate.json` extends is the installed version, and the custom managers of the installed preset are checked with the ones of `renovate.json`. `presetReference`, `withPreset`, `RENOVATE_PRESET_FILE`

## 0.8.0

- `cdk8s-gitops new <name> [--resource] [--chart <chart>]`: the scaffold of an app (the `add-chart` of the repositories), its chart (a vendored Helm chart, else a Deployment and a Service), its namespace and its registrations. Configuration: `chartsDir`, `namespacesFile`, `appRegistrations` (several arrays: the apps and their Flux Kustomizations). Fixed from `add-chart`:
  - the values of a chart whose name has a digit followed by a letter typed by a name that did not exist (`VictoriaMetricsK8sStackValues` for `VictoriaMetricsK8SStackValues`): `valuesTypeName`, also used by `vendor`
  - the namespace not added when its key was in another object of the file (`SECRETS`)
  - an app registered in one array only: never deployed where the Flux apps are listed apart
  - an import inserted inside the last import when it spans several lines
  - a failure leaving the project half changed: every change is computed before any file is written
  - plain resources: the port of the image (80, not 8080), a pinned image, no Ingress (an Ingress or an HTTPRoute, as the cluster exposes its apps)
- `cdk8s-gitops check-vendor`: fail if the vendor directory or `src/config-vendor.ts` is not what `charts.yaml` declares (a revision bumped without `vendor`, an old revision or an undeclared file left). `checkVendor`, `vendorConstants`
- `cdk8s-gitops check-versions`: fail if a version of `src/versions.ts` is not read by a custom manager of `renovate.json`, or if the `kubectl` of `mise.toml` does not target the minor of `k8sApiVersion`. Configuration: `versionsFile`, `renovateFile`, `miseFile`. `checkVersions`, `untrackedVersions`, `miseKubectlVersion`
- `forceJobs(scope)`: `kustomize.toolkit.fluxcd.io/force: enabled` (`FLUX_FORCE_ANNOTATION`) on every Job, recreated by Flux when it changes (immutable)

## 0.7.0

- `disablePrune(scope, kinds)`: `kustomize.toolkit.fluxcd.io/prune: disabled` on the objects of `kinds` (`ObjectKind`: API group and kind, any version), which Flux then never deletes, neither when they are removed from the code nor when their Kustomization is deleted: the databases, volumes and clusters of every app, whatever the `prune` of its Kustomization. `PRUNE_ANNOTATION`

## 0.6.0

- `cdk8s-gitops synth [args]`: `cdk8s synth`, and if it fails, `distDir` restored from git (`git checkout` and `git clean`, the ignored files left as they are). `cdk8s synth` empties its output before running the app: an app that failed left only the apps before it, and a commit of that (a post-upgrade task of Renovate goes on after a failure) deleted the manifests of all the others. `safeSynth`. In the `synth` script of the project: `npm run build && cdk8s-gitops synth`

## 0.5.1

- `DeepPartial`: the keys under an optional key are optional too. It stopped at an optional key (`{...} | undefined` is not an object), whose required subkeys (the keys with a default of `values.schema.json`) had to be set

## 0.5.0

- `cdk8s-gitops vendor`: the types of the Helm values of a chart without `values.schema.json` are inferred from its `values.yaml`, merged with the ones of its subcharts under their key (alias, else name). An object accepts the keys of its defaults only, an empty object, empty array or `null` anything, the items of an array the merged keys of its elements. `inferValuesSchema`, `chartDefaultValues`
- `DeepPartial`: the values a chart sets, `Helm<DeepPartial<Values>>`

## 0.4.0

- `FluxKustomizations`: `existingSource`, the GitRepository of a repository bootstrapped by `flux bootstrap` (`flux-system`): only the Kustomizations of the apps are generated, no GitRepository nor root. `FluxKustomizationsProps` is a union: `name`, `url`, `ref`, `secretRef` and `fluxDir` go together

## 0.3.0

- `cdk8s-gitops secrets encrypt | decrypt | check [--staged]`: the Secrets as cdk8s code, encrypted with sops (the code file by file, the synthesized Secrets value by value, for every environment), and the checks that nothing is committed in clear (CI, pre-commit hook). Configuration: `secretsDir`, `encryptedSecretsDir`, `secretsDistDir`, `compiledSecretsDir`, `environmentsModule`
- `SharedSecret`, `RegistryPullSecret`, `dockerConfigJson`
- `FluxKustomizations`, `fluxApps`: the `GitRepository` and the `Kustomization`s of an environment, one per app directory (CRDs, namespaces and secrets first, `dependsOn`, `wait`)

## 0.2.0

- License: Apache-2.0
- `kubeconform`: the custom resources are validated against the schemas of the CRDs of the project (synthesized `<app>-crds/`, vendored `capi/` and `crds/`), before the CRDs-catalog: the versions the cluster runs, and the CRDs the catalog does not have
- `check-images`: private images, with the credentials of the Docker config (`dockerAuths`)
- `check-images`: a registry sending several `WWW-Authenticate` challenges (Gitea: Bearer and Basic) failed with "Invalid URL": only the Bearer one is read

## 0.1.0

First version, extracted from the tooling of the internal-it-kubernetes repositories:

- `Helm`, `Chart`, `CustomApp`, `applyChartNamespace`, `helmObject`, `splitCollidingFiles`, `moveCrds`, `loadHelmValues`, `toYamlString`
- `cdk8s-gitops vendor`, `update-imports`, `check-synth`, `kubeconform`, `check-images`
- the paths of a project in the `cdk8s-gitops` field of its package.json

Changes from the original tooling:

- Git sources: the `charts` paths are checked out too (only `paths` were)
- HTTP sources: `curl --fail` (an error page was saved as the file)

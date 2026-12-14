# Renovate

The package ships a [Renovate](https://docs.renovatebot.com) preset, `renovate-preset.json`, for
a repository with the project in `cdk8s/`. With it, an upgrade arrives as a pull request that is
ready to review: the new chart, its regenerated types and the resulting manifests.

## Using the preset

Extend it at the tag of the installed version. Renovate reads it from the repository of the
package on github.com, whatever the platform of your repository:

```json
{
  "extends": ["config:recommended", "github>vatesfr/cdk8s-gitops:renovate-preset#v0.17.0"],
  "customManagers": [],
  "packageRules": []
}
```

- Your own managers and rules come after the ones of the preset: a rule of the repository
  overrides a rule of the preset.
- The tag is bumped with the package, in the same pull request (the preset has a manager for
  it, and turns off the one of Renovate for presets, which bumped the tag alone). `check-versions` fails if the tag is not the installed version, and checks your versions
  with the custom managers of the installed preset.
- Renovate must be able to read github.com (a token without any permission, `GITHUB_COM_TOKEN`,
  to avoid rate limits), and to run the post-upgrade commands (`allowedCommands`:
  `^mise trust$`, `^mise run install$`, `^mise run regenerate$`, `^mise run upgrade$`).

Renovate must be self-hosted: the post-upgrade commands need the tooling of the repository,
which the hosted Renovate app cannot run. `init` writes a workflow for GitHub or Gitea Actions
(see [Getting started](getting-started.md#4-add-the-actions-secrets) for the token of the bot).

## What the preset does

- **Every section of `charts.yaml`** has a custom manager: `helmCharts` (HTTP repository or OCI
  registry), `gitRepositories`, `capiComponents`, `manifests` of GitHub releases, `dashboards`
  (by tag, or by commit: the last one of the default branch), `rules`. Each source is read in
  its own section only, with its `depType` for the labels and the commit message. The versions
  of `src/versions.ts` are updated too, through their `// renovate:` comments (see
  [check-versions](commands.md#check-versions)).
- **The output is regenerated in the pull request.** A bump in `cdk8s/` runs `mise run install`
  and `mise run regenerate` (vendor, synth, imports), and commits the result. If it did not,
  the CI would fail (`check-vendor`, `check-synth`).
- **A bump of this package brings the tasks of `mise.toml` up to date** in its pull request
  (`mise run upgrade`, [upgrade](commands.md#upgrade)): the tasks `init` writes, as the new
  version writes them; the other tasks and the tools stay as they are. Also the preset of
  `renovate.json`, and the checkout of the automerge job of the CI workflow.
- **A pull request behind its base branch is rebased** (`rebaseWhen: behind-base-branch`) and
  its output regenerated. The CI checks what the merge will give: another pull request may have
  changed the same output.
- **Commit scopes**: `k8s` for what runs in the cluster, `cdk8s`, `tools`, `ci`.
- **Tooling**: `kubectl` stays on the minor of `k8sApiVersion`, `node` on its LTS, TypeScript on
  6; jest and the dev tooling are grouped.
- **Release age**: a version is proposed once it is 3 days old (see below).
- **Vulnerability alerts** (`osvVulnerabilityAlerts`): a `[SECURITY]` pull request right away for
  a vulnerable package.

## Release age

A compromised release (a hijacked account, tag or registry) is usually found and withdrawn within
days. So the preset proposes a version only once it is 3 days old (`minimumReleaseAge`). Until
then, the update waits under "Pending Status Checks" in the Dependency Dashboard.

What has no release date is not delayed, otherwise it would be held forever
(`minimumReleaseAgeBehaviour: timestamp-optional`): the images and OCI Helm charts outside Docker
Hub (ghcr.io, quay.io and Gitea give none), and the dashboards pinned to a commit. Renovate warns
about them in the Dependency Dashboard. HTTP Helm repositories (the `created` date of their
index), GitHub, npm and Docker Hub do have a release date.

The vulnerability alerts (OSV database) cover the packages (npm...), not the images or the
charts. If you need a critical fix now, tick it in the Dependency Dashboard, or bump it by hand
(`charts.yaml`, `mise run regenerate`). But urgency is also what an attacker relies on: first
check that the advisory comes from the project itself, that the release was published as usual
(same repository and maintainers, a signed tag if they sign), and that its diff is the announced
fix.

## Automerge of what deploys nothing

Many Renovate pull requests change nothing in the cluster: the TypeScript tooling, the tools of
`mise.toml`, a chart, dashboard or rules source whose output did not change. Renovate cannot tell
them apart: it decides its `automerge` from the package and the files it bumps, before the
post-upgrade commands regenerate the output.

`cdk8s-gitops-automerge` decides after the CI. It runs in a job of the CI once the checks passed
(`init` writes it with Renovate), and merges the pull request through the API of the forge
(`--platform gitea`, the default, or `github`) when:

- it is a pull request of the bot (`--author`, default `renovate-bot`) on a `renovate/` branch,
  not a draft, and every commit is by the bot (`--author-email`, its `RENOVATE_GIT_AUTHOR`): a
  commit pushed by someone else on the branch needs a review;
- its head is the commit the CI checked (`--sha`): a commit pushed since is not merged;
- it changes nothing that Flux deploys (`distDir`, `secretsDistDir`), nor the encrypted code of
  the secrets (`encryptedSecretsDir`), `renovate.json`, `.gitea/`, `.github/` or `.sops.yaml`.
  The CI files are excluded because a pull request runs its own version of the CI. One
  exception: a manifest of `distDir` whose only change is the version of its chart in the
  `helm.sh/chart` label of its objects (below).

Otherwise it prints why and succeeds: the pull request waits for a review. The CI
(`check-vendor`, `check-synth`) guarantees that the committed output is the output of the code,
so nothing changes in the cluster. The release age still applies.

### A chart bump that changes only its label

A Helm chart writes its version in the `helm.sh/chart` label of its objects
(`helm.sh/chart: grafana-15.0.0`). A bump of a chart that renders the same objects still changes
every manifest of the chart, by this label only: Kubernetes and Flux set it, nothing that runs
changes. Such a pull request is merged: the automerge reads each manifest it changes, before and
after (the API of the forge), and accepts the change of a line `helm.sh/chart: <value>` in the
labels of an object (`metadata.labels`), nothing else. Not in the labels of the pods of a
template, whose change restarts them, nor in a selector. A new, deleted or renamed manifest is
not merged either. The manifests are read only when they are all that keeps the pull request
from being merged, and when it changes at most 100 of them.

The check reads the text as the synth writes it (block style, indented by 2), without a YAML
parser: the command loads no package (see Security). Any other form is not merged.

### Chaining the merges

Once a pull request is merged, the others of the same Renovate run are behind the base branch.
Only Renovate can rebase them: it regenerates their output, and the forge cannot rebase a lock
file that conflicts. `--dispatch renovate.yaml` runs the Renovate workflow right away instead of next
week (Renovate updates its branches outside its `schedule`, `updateNotScheduled`). It rebases
them, their CI runs again, and the next one that deploys nothing is merged and runs Renovate
again, until none is left: one pull request merged per run of Renovate and of the CI. The pull
requests waiting for a review are rebased too, and their CI runs again. The Renovate workflow
needs a `workflow_dispatch` trigger (on Gitea, 1.23 or later for the API). On GitHub, the
workflow written by `init` runs one at a time (`concurrency`), and the token of the bot needs
write access to actions.

On GitHub, the branch is deleted after the merge (already deleted by the "Automatically delete
head branches" setting: fine). The merge method is `--style` (`merge`, `squash` or `rebase`),
which the repository must allow.

### Security

The job holds the token of the bot, which can merge (Actions secret `RENOVATE_TOKEN`), in a pull
request whose packages are not reviewed yet. So it runs none of the pull request: it checks out
the base branch (`ref: ${{ github.base_ref }}`), reviewed, and installs its packages. A pull
request bumping `@vates/cdk8s-gitops` does not run its new version with the token, nor can one
change the protected paths through the `cdk8s-gitops` field of `package.json`: the pull request
itself is only read through the API of the forge. And it runs as little as possible: no action
but the checkout (it uses the node of the runner image, not `mise-action`), `npm ci
--ignore-scripts`, and `cdk8s-gitops-automerge` is a separate command that loads no package (the
CLI `cdk8s-gitops` loads them all).

What is left: the workflow file is the one of the pull request (a `pull_request` event runs it),
and Renovate bumps the actions it uses. A compromised version of `actions/checkout` would run in
this job before the step with the token. The release age of the preset applies to it, as to the
packages.

The branch protection of the base branch must let the bot merge without an approval. An existing
repository can copy the `automerge` job from the CI that `init` writes.

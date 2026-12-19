# cdk8s-gitops training (2 hours)

A hands-on training: from an empty git repository to a [kind](https://kind.sigs.k8s.io)
cluster deployed by Flux, with an app written in TypeScript, a Helm chart with typed values, a
secret encrypted with sops, and the upgrade of a chart.

**Audience**: people at ease with Kubernetes (kubectl, manifests, Helm) who are new to cdk8s.
TypeScript is not required: the code stays simple and is given.

**At the end**, everyone knows how to:

- create a repository with `init`, and find their way in it;
- add an app, in TypeScript or from a Helm chart, and review the diff of its manifests;
- use custom resources, typed from their CRDs;
- tell what the CI checks, and why it fails;
- encrypt a secret for the people and for the cluster;
- upgrade a chart as Renovate does.

## Schedule

| Time | Length | Module | What we do |
| --- | --- | --- | --- |
| 0:00 | 10 min | [1. Introduction](01-introduction.md) | the problem, the idea, the architecture |
| 0:10 | 20 min | [2. The repository](02-repository.md) | `init`, the layout, `synth`, `ci`, the first push |
| 0:30 | 15 min | [3. Flux](03-flux.md) | the key of the cluster, the bootstrap, the first deployment |
| 0:45 | 20 min | [4. An app in TypeScript](04-first-app.md) | `mise new`, the types, the errors the CI catches |
| 1:05 | 15 min | [5. A Helm chart](05-helm.md) | `charts.yaml`, vendoring, typed values |
| 1:20 | 15 min | [6. A secret](06-secrets.md) | sops, the pre-commit hook, a Secret read by the app, nothing left in clear |
| 1:35 | 15 min | [7. Custom resources](07-crds.md) | the CRDs of a chart, their types, the order of Flux |
| 1:50 | 10 min | [8. An upgrade](08-upgrade.md) | what Renovate does, wrap-up |
| | | [9. Bonus](09-bonus.md) | for the fast ones: a Secret in two namespaces, removing a secret, pinned images, Renovate, the automerge |

The [prerequisites](00-prerequisites.md) (the tools, the kind cluster) are done **before** the
session: their downloads do not fit in the 2 hours.

## The cluster

Each participant works on their own kind cluster ([`cluster/`](cluster/)), with:

- a **Gitea** on <http://localhost:3000> (user `training`, password `training`): each one pushes
  their repository there, and Flux follows it;
- **Flux**, installed by `flux install`.

![The cluster of the training: on the workstation, the repository ~/training/demo (cdk8s/src/*.ts, cdk8s-dist/prod/, and the encrypted Secrets of cdk8s-secrets/prod/) is pushed with git push to Gitea, in the kind cluster "training" (namespace gitea, reached on localhost:3000 through a NodePort); Flux (namespace flux-system, its GitRepository fluxcd-config) pulls it from http://gitea-http.gitea.svc.cluster.local:3000 and applies cdk8s-dist/prod/ as is and cdk8s-secrets/prod/ decrypted with the key sops-age of the cluster, a Kustomization per app in the order of dependsOn; kubectl and flux on the workstation use the context kind-training, flux reconcile to apply at once](../images/training-cluster.svg)

## Notes for the trainer

- **[`ci/run.sh`](ci/run.sh) plays the whole training**: every command of modules 2 to 8 and of
  bonus a to c, the outputs and errors they quote checked, and after each push the
  Kustomizations Ready at that commit, the pods and the pages served. The workflow `Training`
  runs it on a kind cluster at each push of `docs/training/`; check it passed before a
  session. Locally, after `cluster/up.sh`: `ci/run.sh` (it **empties `~/training`**; another
  directory: `TRAINING_DIR=...`), or `ci/run.sh --no-cluster` for the workstation only. Bonus d
  and e (Renovate) are not in it.
- **The cluster part was not tested end to end**: the scripts of `cluster/`, the bootstrap of
  Flux (module 3) and the checks in the cluster (`kubectl`, `flux`, the deployment of
  cert-manager, the Secrets of bonus a and b) were never run. Go through them once before the
  session. What was run, with `@vates/cdk8s-gitops` 0.28.0 to 0.33.1
  (the latest for what changed since: the CRDs at the vendor, the namespaces, the dependencies,
  the age keys of `.sops.yaml`, `SECRETS` filled by `secret-new`, `.vscode/`),
  on a real project:
  - every command on the workstation (`init`, `synth`, `new`, `regenerate`, `sops`, `ci`, the
    hook, `pin-images`, the CRDs of cert-manager and their types, the secrets of the bonus),
    with the outputs and errors quoted in the modules;
  - the Gitea of `cluster/gitea.yaml`, run alone in a container: the user created, the
    repository created by the first push, and bonus d and e against it (the bot, Renovate
    45.30.2 and its pull requests, the automerge).
- Send the prerequisites a week before, and ask everyone to run `./up.sh` in `cluster/`: it is
  the step most likely to fail (Docker, ports).
- The outputs quoted in the modules come from a real run; the hashes and keys differ for each
  person.
- Running late: the "Going further" parts can be skipped without breaking what follows, and
  module 8 can be a demo.
- Someone lost: each module gives the whole content of the files it changes, to start again
  from there.
- Gitea keeps its data in an `emptyDir`: if its pod restarts, the repositories are gone, and
  Flux has nothing to follow. Push again (`git push -u origin main`).

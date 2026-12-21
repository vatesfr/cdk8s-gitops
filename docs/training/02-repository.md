# 2. The repository (20 min)

## An empty repository

```bash
mkdir -p ~/training/demo && cd ~/training/demo
git init -b main
# the Gitea of the cluster; credentials in the URL are fine for a training only
git remote add origin http://training:training@localhost:3000/training/demo.git
```

## `init`

```bash
npx --yes @vates/cdk8s-gitops@0.34.1 init \
  --age-recipient "me=$(grep -o 'age1pq1[0-9a-z]*' ~/.config/sops/age/keys.txt | head -n 1)" \
  --k8s-version 1.37.0 \
  --git-url http://gitea-http.gitea.svc.cluster.local:3000/training/demo.git \
  --no-ci --no-renovate
```

- `--age-recipient`: your public key, the secrets are encrypted for it; `me=`, its name in
  `.sops.yaml`.
- `--k8s-version`: the version of the cluster, for the types of the API, `helm template` and
  kubeconform.
- `--git-url`: the URL **Flux** follows, the address of Gitea *in* the cluster, not
  `localhost` (default: the URL of `origin`).
- `--no-ci --no-renovate`: no GitHub or Gitea Actions workflows, our Gitea has no runner. A
  real repository keeps them (module 8).

`init` only writes files, it downloads nothing. It prints what comes next:

```
Next steps:
  mise trust && mise install
  mise dependances
  mise run import   # the types of Kubernetes 1.37.0
  mise synth
  git add -A
  mise ci -- --skip check-images
  git commit
Then the Flux of the cluster: README.md
```

## The layout (5 min of reading)

| File | |
| --- | --- |
| `mise.toml` | the tools (node, helm, kubectl, sops, age...) and the tasks (`mise synth`, `mise ci`...) |
| `cdk8s/src/main.ts` | **`APPS`**: the apps, each one a directory of `cdk8s-dist/prod/` |
| `cdk8s/src/config.ts` | **`NAMESPACES`** and their Pod Security level (`restricted` by default); **`SECRETS`**, the names of the Secrets |
| `cdk8s/src/environments.ts` | the clusters (here `prod`) and the branch their Flux follows |
| `cdk8s/charts.yaml` | what comes from outside: Helm charts, manifests, CRDs |
| `cdk8s/test/clusters.test.ts` | the tests: Pod Security, namespaces |
| `.sops.yaml` | who can decrypt what |
| `.githooks/pre-commit` | refuses a secret in clear |
| `.vscode/` | the extensions VS Code proposes, Prettier on save, the generated files read-only |
| `README.md` | how to use the repository, the bootstrap of Flux included |

Open `cdk8s/src/main.ts`: `APPS` has one app, `namespaces`. Below, the loop synthesizes each
app, then `FluxKustomizations` writes **one Flux Kustomization per app**.

## Install, import, synth

```bash
mise trust && mise install     # the tools of mise.toml
mise dependances               # npm install, and the git hook
mise run import                # the types of the Kubernetes 1.37 API (cdk8s/src/imports/k8s.ts)
mise synth
```

```
  - ../cdk8s-dist/prod/fluxcd-git/GitRepository.fluxcd-config.k8s.yaml
  - ../cdk8s-dist/prod/fluxcd-git/Kustomization.fluxcd-config.k8s.yaml
  - ../cdk8s-dist/prod/fluxcd-git/Kustomization.namespaces.k8s.yaml
  - ../cdk8s-dist/prod/fluxcd-git/Kustomization.secrets.k8s.yaml
  - ../cdk8s-dist/prod/namespaces/Namespace.flux-system.k8s.yaml
```

**One file per object**, named `<Kind>.<name>.k8s.yaml`: the diff of a pull request reads object
by object. Look at:

- `cdk8s-dist/prod/fluxcd-git/GitRepository.fluxcd-config.k8s.yaml`: our Gitea URL, and the
  Secret `git-credentials`;
- `Kustomization.fluxcd-config.k8s.yaml`: the root Kustomization, which applies `fluxcd-git/`
  itself: Flux manages its own configuration;
- `Kustomization.secrets.k8s.yaml`: it applies `cdk8s-secrets/prod/`, decrypted with the Secret
  `sops-age`;
- `Namespace.flux-system.k8s.yaml`: the labels `pod-security.kubernetes.io/*: restricted`.

Open the repository in the editor, `code .` (it proposes the extensions of `.vscode/` if they are
missing): the completion needs `node_modules` and the types of the import, it works from now on.

## The CI, locally

```bash
git add -A                      # check-synth compares the synth with the staged files
mise ci
```

```
=== check-format / lint / test / check-vendor / check-versions / check-synth / ...
=== kubeconform: cdk8s-gitops kubeconform
Summary: 5 resources found in 5 files - Valid: 5, Invalid: 0, Errors: 0, Skipped: 0
=== check-secrets: cdk8s-gitops secrets check
Secrets OK: nothing in clear (29 files)
=== check-namespaces: cdk8s-gitops check-namespaces
Namespaces OK: every namespaced object has one

CI OK: 10 steps
```

The same steps as the CI of a real repository. Offline: `mise ci -- --skip check-images`.

## Commit and push

```bash
git commit -m "feat: the project"     # the pre-commit hook checks the secrets
git push -u origin main               # Gitea creates the repository training/demo (private)
```

Open <http://localhost:3000/training/demo>, signed in as `training` (password `training`): the
repository is private, Flux will need credentials too (module 3). `cdk8s-dist/` is in it.

> `git commit` refuses without an identity: `git config user.name "..."` and
> `git config user.email "..."`.

Next: [3. Flux](03-flux.md).

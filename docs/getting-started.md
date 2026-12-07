# Getting started

This guide goes from a workstation with nothing installed (Linux or macOS) to a repository
deployed by Flux. You need `git`, `curl` and `kubectl` access to the cluster. Everything else
comes from [mise](https://mise.jdx.dev): node (and with it `npm` and `npx`), helm, kubeconform,
sops and age, at the versions the repository pins.

## 1. Install mise and node

node is needed for the commands you run outside a repository (`npx`):

```bash
curl https://mise.run | sh
echo 'eval "$(~/.local/bin/mise activate bash)"' >> ~/.bashrc   # zsh: ~/.zshrc, activate zsh
exec $SHELL                                                     # a new shell, with mise active
mise use -g node@24                                             # node, npm, npx
node --version && npx --version
```

## 2. Create your age key

The secrets are encrypted for the age keys of the people who may read them (see
[Secrets](secrets.md)). Each person creates one key, once. The private key stays in
`~/.config/sops/age/keys.txt`, where sops looks for it. The public key (`age1pq1...`) is the one
you give to `init`, and to the people who add you to a repository.

```bash
mkdir -p ~/.config/sops/age
mise exec age@1.3.2 -- age-keygen -pq -o ~/.config/sops/age/keys.txt   # prints "Public key: age1pq1..."
```

Prefer a post-quantum key (`-pq`, the default of `age-keygen` from age 1.4.0). The secrets stay
in git for years: those encrypted today for a classic key (`age1...`, or an `ssh-ed25519`
public key, which sops also accepts) could be decrypted by a future quantum computer. sops
decrypts with a post-quantum key from 3.12.0, and so does Flux (its kustomize-controller v1.10.1
ships sops 3.13.3).

## 3. Create the repository

Create an empty repository on your Gitea (no README), clone it, and generate the project with
`init` (see [below](#init)). Then follow the steps it prints:

```bash
git clone https://<gitea>/<org>/<repo>.git && cd <repo>
npx --yes @vates/cdk8s-gitops@latest init --age-recipient age1... --k8s-version 1.37.3
mise trust && mise install       # the tools of mise.toml
mise dependances                 # npm install, and the git hooks
mise run import                  # the types of the Kubernetes API (src/imports/)
mise synth                       # cdk8s-dist/
mise ci -- --skip check-images   # the checks of the CI (check-images needs the network)
git add -A && git commit -m "feat: the project" && git push -u origin main
```

## 4. Add the Actions secrets

In the settings of the repository (Actions, Secrets), for its CI and its Renovate:

| Secret | |
| --- | --- |
| `RENOVATE_TOKEN` | a token of the Renovate bot account (`--bot`, default `renovate-bot`). The bot must be a collaborator of the repository with write access: it pushes branches and merges what deploys nothing |
| `RENOVATE_GITHUB_COM_TOKEN` | a github.com token without any permission, for release lookups, changelogs and the preset (the GitHub API is rate-limited without a token) |

## 5. Bootstrap Flux

Follow the `README.md` that `init` wrote, section Flux: install Flux, create by hand the Secrets
`git-credentials` and `sops-age` in `flux-system` (they are never committed), add the public key
of the cluster to `.sops.yaml`, then run `kubectl apply -f cdk8s-dist/prod/fluxcd-git/` once.
From then on, every merge into `main` is deployed.

## Next steps

Add an app with `mise new <name>` (for a Helm chart, declare it in `cdk8s/charts.yaml` first and
run `mise regenerate`), run `mise synth`, and open a pull request. The diff of `cdk8s-dist/` is
what will change in the cluster. See [Project setup](project.md) and
[Commands and checks](commands.md).

## init

`cdk8s-gitops init` runs at the root of a new repository. Its `origin` is the repository that
Flux will follow. It writes a minimal project that passes its CI:

```bash
npx --yes @vates/cdk8s-gitops init --age-recipient age1... [--k8s-version 1.37.3]
```

It writes:

- `cdk8s/`: the project in the [standard layout](project.md#layout), with its tooling
  (TypeScript, ESLint, Prettier, Jest) at the versions of the package. It has one environment,
  `prod`; an app `namespaces`, whose namespaces are labeled with their Pod Security level
  (`restricted` by default); and the [Flux](flux.md) of the cluster (`fluxcd-git`: its
  GitRepository, the root Kustomization, one Kustomization per app). `APPS` in `src/main.ts`
  is where [`new`](commands.md#new) adds an app. Tests check the namespaces and the Pod
  Security levels.
- `mise.toml`: the tools, `kubectl` at `--k8s-version`, and the tasks (`synth`, `regenerate`,
  `new`, `ci`, `sops`...). `k8sApiVersion` in `charts.yaml` is the minor of that version
  (`x.y.0`), the one `cdk8s import` has types for.
- `.gitea/workflows/`: the CI (`mise ci`) and a self-hosted [Renovate](renovate.md), with the
  [automerge](renovate.md#automerge-of-what-deploys-nothing). `renovate.json` extends the
  preset at the installed version.
- [sops](secrets.md): `.sops.yaml` for the `--age-recipient` keys (one flag per person; add the
  key of the cluster once it exists), `cdk8s-secrets/prod/`, and an example secret.
- `.githooks/`: the pre-commit hook that refuses a secret in clear.

Nothing is downloaded, and no file is overwritten: if a file exists, `init` fails and writes
nothing. Then run what it prints: `mise dependances`, `mise run import`, `mise synth`, `mise ci`,
and the bootstrap of Flux (in the `README.md` it writes).

### Options

| Option | Default | |
| --- | --- | --- |
| `--name <name>` | the directory | the name of the project |
| `--git-url <url>` | `origin` | the repository Flux follows |
| `--k8s-version <x.y.z>` | `1.37` | the Kubernetes version of the cluster |
| `--age-recipient <key>` | | an age or `ssh-ed25519` public key of `.sops.yaml`, once per person (required with sops) |
| `--cluster <name>` | `prod` | a cluster, once per cluster (see below) |
| `--gitea-url <url>` | the host of `--git-url` | the Gitea instance Renovate talks to |
| `--bot <login>` | `renovate-bot` | the account of the Renovate bot |
| `--bot-email <email>` | `renovate@<host>` | the git email of its commits: the only author the automerge accepts |
| `--no-mise` | | no `mise.toml` (needs `--no-gitea --no-renovate`: they run the tasks of mise) |
| `--no-gitea` | | no workflows |
| `--no-renovate` | | no Renovate |
| `--no-sops` | | no secrets |
| `--no-hooks` | | no git hooks |

### Several clusters

Pass `--cluster <name>` once per cluster to deploy several clusters from one repository. Each
cluster is an environment with:

- its manifests in `cdk8s-dist/<cluster>/`;
- its Secrets in `cdk8s-secrets/<cluster>/`, with its own rule in `.sops.yaml`, so that a
  cluster can only decrypt its own Secrets;
- its own Flux.

An app goes on every cluster, or only on the ones listed in its `clusters` in `APPS`. Its
namespace goes on the clusters of `NAMESPACE_CLUSTERS` (`src/config.ts`), and a test checks that
each cluster has the namespaces of its apps. `crdSourceDir` lists the clusters, so that the
CRDs of each are imported. All the clusters share one Kubernetes version (`k8sApiVersion`,
`kubectl`).

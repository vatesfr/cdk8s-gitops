# 0. Prerequisites (before the session, ~20 min)

To do **before** the training, on Linux or macOS. You need `git`, `curl` and Docker.

## 1. mise and the tools

[mise](https://mise.jdx.dev) installs the tools at the versions given. The repository created
during the training pins its own in its `mise.toml`; the ones below are for outside of it: the
cluster, `npx`, the age key.

```bash
curl https://mise.run | sh
echo 'eval "$(~/.local/bin/mise activate bash)"' >> ~/.bashrc   # zsh: ~/.zshrc, activate zsh
exec $SHELL
mise use -g node@24 kind@0.33.0 flux2@2.10.2 kubectl@1.37.0 age@1.4.0
node --version && kind version && flux version --client && kubectl version --client
```

## 2. Your age key

The secrets are encrypted for the age keys of the people who may read them. **If you already
have a key** in `~/.config/sops/age/keys.txt`, keep it: the command below would overwrite it.

```bash
test -f ~/.config/sops/age/keys.txt && echo "a key already: keep it" || {
  mkdir -p ~/.config/sops/age
  age-keygen -pq -o ~/.config/sops/age/keys.txt
}
grep -o 'age1pq1[0-9a-z]*' ~/.config/sops/age/keys.txt   # the public key, for module 2
```

`-pq`: a post-quantum key, recommended, since the secrets stay in git for years.

## 3. The kind cluster

The scripts are in [`docs/training/cluster/`](cluster/) of this repository:

```bash
git clone https://github.com/vatesfr/cdk8s-gitops.git
cd cdk8s-gitops/docs/training/cluster
./up.sh
```

It:

1. creates a kind cluster `training` (Kubernetes 1.37), its port 3000 exposed on the
   workstation;
2. deploys Gitea in it, with the user `training`, password `training`;
3. installs Flux (`flux install`).

The cluster can stay up until the session. `./down.sh` deletes it.

## 4. An editor

The code of the training is typed: an editor shows the Kubernetes API as you type. With
[VS Code](https://code.visualstudio.com) and its extensions for the repository:

```bash
code --install-extension esbenp.prettier-vscode    # formats as the CI checks
code --install-extension dbaeumer.vscode-eslint    # the lint of the CI, as you type
code --install-extension redhat.vscode-yaml        # completes and checks charts.yaml
```

TypeScript needs nothing: completion, documentation on hover and errors come with VS Code. The
repository of module 2 recommends the same extensions (`.vscode/`).
Another editor with a TypeScript language server does the same.

## 5. Check

```bash
kubectl --context kind-training get nodes                     # Ready
curl -s localhost:3000/api/healthz | grep -q pass && echo Gitea OK
flux check
code --version
```

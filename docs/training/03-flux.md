# 3. Flux (15 min)

Flux is already installed in the cluster (`up.sh` ran `flux install`). The section Flux of the
`README.md` of the repository lists what is done **once per cluster**:

```bash
kubectl config use-context kind-training
```

## 1. The credentials of the repository

Flux reads a private repository: the Secret `git-credentials` that the `GitRepository`
references, created by hand, never committed.

```bash
kubectl -n flux-system create secret generic git-credentials \
  --from-literal=username=training --from-literal=password=training
```

## 2. The age key of the cluster

The cluster has its own age key, to decrypt **its** Secrets. The private key only lives in the
cluster, in the Secret `sops-age`.

```bash
age-keygen -pq -o ~/training/cluster.agekey      # outside the repository
kubectl -n flux-system create secret generic sops-age \
  --from-file=age.agekey=$HOME/training/cluster.agekey
grep -o 'age1pq1[0-9a-z]*' ~/training/cluster.agekey | head -n 1   # its public key
```

Add the public key to `.sops.yaml`: an anchor in `keys`, used in the rule of
`cdk8s-secrets/prod/`, and **only** there.

```yaml
keys:
  - &fluxcd_prod age1pq1...         # the cluster
  - &recipient_1 age1pq1...         # you
creation_rules:
  - path_regex: cdk8s-secrets/prod/.*\.yaml$
    encrypted_regex: ^(data|stringData)$
    age: [*recipient_1, *fluxcd_prod]   # the deployed Secrets: you and the cluster
  - path_regex: cdk8s/secrets/.*\.sops$
    age: [*recipient_1]                  # the code of the secrets: people only
```

With several clusters, each has its rule and its key: a cluster can only decrypt its own
Secrets. There is no secret to encrypt again yet (otherwise: `mise sops`, which decrypts what it
encrypts again).

```bash
git commit -am "chore(sops): the key of the cluster" && git push
```

## 3. The bootstrap

```bash
kubectl apply -f cdk8s-dist/prod/fluxcd-git/
flux get kustomizations --watch      # Ctrl-C once everything is Ready
```

```
NAME           REVISION            SUSPENDED  READY  MESSAGE
fluxcd-config  main@sha1:...       False      True   Applied revision: main@sha1:...
namespaces     main@sha1:...       False      True   Applied revision: main@sha1:...
secrets        main@sha1:...       False      True   Applied revision: main@sha1:...
```

This is the **only** `kubectl apply`. From now on, everything goes through git: the
Kustomization `fluxcd-config` applies `fluxcd-git/`, and with it the Kustomizations of the apps
added later.

```bash
kubectl get namespace flux-system --show-labels    # the pod-security labels, from the repository
```

## The loop

For the rest of the training:

```bash
mise synth && git add -A && mise ci        # locally
git commit -m "..." && git push
flux reconcile source git fluxcd-config    # without waiting for the 1 min interval
flux get kustomizations
```

> In real life, through a pull request: the CI runs `mise ci`, you review the diff of
> `cdk8s-dist/`, merge, and Flux deploys `main`.

Next: [4. An app in TypeScript](04-first-app.md).

# Secrets

The Secrets are cdk8s code too. You write them in clear in `src/secrets/`, which is
**gitignored**, and commit them encrypted with [sops](https://github.com/getsops/sops) and
[age](https://age-encryption.org):

```
cdk8s/src/secrets/<app>.ts          the code, in clear: gitignored, never committed
cdk8s/secrets/<app>.ts.sops         the same code, encrypted as a whole: to share it
cdk8s-secrets/<env>/<app>/          the Secrets it synthesizes, values encrypted: deployed
```

The GitOps engine decrypts the Secrets with the age key of the cluster (Flux: the `sops-age`
Secret, see [Flux](flux.md)). The commands below are the mise tasks of a project made by
`init`; without mise, see [Commands](#commands).

## Workflow

![The workflow of the secrets: mise secret-new writes src/secrets/<app>.ts, in clear on your workstation; mise sops encrypts it into secrets/<app>.ts.sops (the code, for the people) and cdk8s-secrets/<env>/<app>/ (the Secrets, for the clusters), committed; after the merge, Flux decrypts and applies them; mise unsops decrypts the code back after a pull](images/secrets-workflow.svg)

Only the encrypted files are committed, and `mise sops` deletes the code in clear once encrypted:
`mise unsops <app>` decrypts the code of an app to change it.

**What there is**: `mise secret-ls`, each app, whether its code is in clear, and its Secrets of
every environment with their keys (only the values are encrypted):

```
APP       IN CLEAR                               SECRETS
grafana   no                                     prod: grafana/admin (password, user)
podinfo   yes, differs from the encrypted code   prod: podinfo/podinfo (message)
```

"Differs": a change to encrypt (`mise sops`), or a copy older than the encrypted one, after a
pull (`mise unsops <app> --force`). Without the key, a file in clear is not compared. With the
shell completion of mise (`mise completion bash`, zsh, fish), `mise unsops <TAB>` and
`mise secret-rm <TAB>` complete the names of the apps, `mise sops --<TAB>` its options.

**Add the secrets of an app**

1. `mise secret-new [<type>] <app>`: `src/secrets/<app>.ts`, to fill in (see
   [Writing a secret](#writing-a-secret)).
2. Set the real values in it.
3. `mise sops`: the code encrypted in `secrets/`, the Secrets in `cdk8s-secrets/<env>/<app>/`,
   then the code in clear deleted (`--keep` keeps it, to change it again right away).
4. Commit the encrypted files, both `secrets/<app>.ts.sops` and `cdk8s-secrets/`, and the
   example if a new one was written (`src/secrets.example/<app>.ts`); never `src/secrets/`.
   The pre-commit hook refuses both: a file of `src/secrets/`, and the code without its
   Secrets (the cluster would never get them).
5. `mise synth`: an app using the Secret (pull Secret, env, volume) now waits for the
   Kustomization `secrets`, nothing to declare ([Flux](flux.md)).

**Change a secret**

1. `mise unsops <app>`: the code of this app in `src/secrets/` (and the files it imports), as
   on `main`; `mise unsops` alone decrypts every secret. It refuses to overwrite a file changed
   locally and not encrypted yet (`--force` discards the change).
2. Change the values (a password rotated, a new key).
3. `mise sops`: only what changed is encrypted again, so the diff is the Secrets changed; then
   the code in clear is deleted.
4. Commit. Flux applies them; a pod reading the Secret as environment variables must be
   restarted to see the new values (a mounted Secret is updated by the kubelet, except with `subPath`).

`mise sops` does not need every secret in clear: it decrypts the code missing from
`src/secrets/` for the synth, and deletes it after. A file of `src/secrets/` deleted by hand is
decrypted back this way: it does not delete its secret, only `mise secret-rm` does.

**Nothing in clear**: the code of the secrets only exists in clear while you change it. Nothing
for a tool reading the working tree (an editor extension, an agent, a backup) to find, and no
copy in clear older than the encrypted one after a pull: such a copy is encrypted as it is, its
values back to the old ones. With `--keep`, `mise unsops` after a pull. The key of age still
decrypts everything: deleting the code in clear protects from what reads the files, not from
who has the key.

**Remove the secrets of an app**: `mise secret-rm <app>` deletes its code (in clear, encrypted,
its example) and its Secrets of every environment, then commit. No key needed: it runs anywhere,
the CI or an agent included. The other workstations still have the code in clear: their next
`mise unsops` deletes it, if it is the version the commit deleted (decrypted from the git
history); a version changed since is kept, with a warning. Without that, their next `mise sops`
would encrypt the secrets again. A workstation without code in clear (the default) has nothing
to delete.

**After a pull**, a code in clear kept (`--keep`, or from before 0.31.0): `mise unsops`, so that
the next `mise sops` does not work on an old copy, nor on the secrets removed since.

## Writing a secret

A file of `src/secrets/` whose default export is a `Chart` class is an app. It is synthesized
once per environment of the project (`ENVIRONMENTS`, exported by `src/environments.ts`: objects
with a `name`), which it receives as its third argument. Any other file, such as a helper, is
only encrypted.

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

`npx cdk8s-gitops secrets new [<type>] <app>` (`mise secret-new [<type>] <app>`) starts the
file of an app: a copy of its example `src/secrets.example/<app>.ts` (fake values, committed)
when there is one, else a Secret in the namespace of the app (its key in `NAMESPACES`), written
to both, its name added to `SECRETS` (`src/config.ts`) for the charts that use it:
`secretKeyRef: { name: SECRETS.<app>, ... }`. Its type, as `kubectl create secret <type>`:

- `generic` (the default): values, a `KubeSecret`;
- `docker-registry`: image pull credentials, a `RegistryPullSecret`;
- `tls`: a certificate and its private key (`kubernetes.io/tls`, `tls.crt` and `tls.key`).

It writes nothing if the app already has secrets, in `src/secrets/` or encrypted
(`secrets decrypt` first). Then set the values and encrypt.

`SharedSecret` is the same Secret in several namespaces. `RegistryPullSecret` is an image pull
Secret (`dockerConfigJson`).

## Reading a secret

Reading needs an age private key among the recipients of the file (see
[Recipients](#recipients)). The values then print in clear: never paste them in an issue, a
chat or a log.

- **The code**: `mise unsops`, then read `src/secrets/<app>.ts`.
- **A Secret as it is deployed**, its values decrypted:

  ```bash
  sops -d cdk8s-secrets/prod/<app>/Secret.<name>.k8s.yaml   # from the root of the repository
  ```

  Its metadata (name, namespace, keys) is readable without a key: only the values are encrypted.
- **In the cluster**, a value (a Secret holds it in base64):

  ```bash
  kubectl get secret <name> -n <namespace> -o jsonpath='{.data.<key>}' | base64 -d
  ```

  A difference with the file is a change not deployed yet (`flux get kustomizations secrets`),
  or a Secret changed by hand: Flux overwrites it at its next reconciliation.

## Commands

```bash
npx cdk8s-gitops secrets new [<type>] <app>         # the file of an app, from its example
npx cdk8s-gitops secrets encrypt                    # builds, encrypts src/secrets/ (the rest decrypted for the synth), deletes the code in clear (--keep: keep it; --prune: delete the Secrets the code no longer synthesizes)
npx cdk8s-gitops secrets decrypt [<app>]            # every secret, or the code of an app (--force: discard your local changes), deletes what was removed
npx cdk8s-gitops secrets remove <app>               # the secrets of an app, encrypted and in clear (no key needed)
npx cdk8s-gitops secrets list [--names]             # each app, in clear or not, its Secrets (--names: the apps only, no key needed)
npx cdk8s-gitops secrets check                      # in the CI: nothing in clear (no key needed)
npx cdk8s-gitops secrets check --staged             # in the pre-commit hook: the same, on the staged files, and none left out
npx cdk8s-gitops secrets age list                   # the age keys of .sops.yaml, what they decrypt (no key needed)
npx cdk8s-gitops secrets age add <name>=<key>...    # people, in every rule (--cluster <env> <key>: the key of a cluster); .sops.yaml only
npx cdk8s-gitops secrets age remove <name>...       # keys removed, what they could decrypt printed; .sops.yaml only
npx cdk8s-gitops secrets age rename <name> <new>    # a person renamed (its anchor)
npx cdk8s-gitops secrets reencrypt                  # the encrypted files encrypted again for the keys of .sops.yaml
```

`encrypt` re-encrypts only what changed. sops is not deterministic, so this keeps the diffs
clean: encrypting twice changes nothing. It synthesizes first, so a failing app encrypts
nothing; the plain manifests only exist in a private temporary directory.

## Recipients

`.sops.yaml`, at the root of the repository, lists who can decrypt what:

- the code of the secrets: the people (their age or `ssh-ed25519` public keys);
- the manifests of an environment: the people and the key of its cluster. Only their values are
  encrypted, so the metadata stays readable in the diffs.

```yaml
keys:
  - &joseph age1pq1...
  - &alice age1pq1...
  - &fluxcd_prod age1pq1...   # its private key: the sops-age Secret of the cluster, created by hand
creation_rules:
  - path_regex: cdk8s-secrets/prod/.*\.yaml$
    encrypted_regex: ^(data|stringData)$
    age: [*joseph, *alice, *fluxcd_prod]
  - path_regex: cdk8s/secrets/.*\.sops$
    age: [*joseph, *alice]
```

Use post-quantum keys (`age-keygen -pq`, see [Getting started](getting-started.md#2-create-your-age-key)).
The anchors are the names of the keys: a person by their name, `fluxcd_<env>` the cluster of an
environment (any `fluxcd_*` anchor is a cluster, of the environment of its rule: an older
`fluxcd_kubernetes_1` in the rule of `prod` is the cluster of `prod`). A person is in every rule (the code of an app has the values of every environment),
a cluster in the rule of its environment only.

### Managing the keys

The keys are changed with `secrets age` (mise: `age-ls`, `age-add`, `age-rm`), which writes
`.sops.yaml` only, as these rules want it, its comments and layout kept, and checks that sops
loads it. No key is needed: a newcomer adds their own key in a pull request. The files are then
encrypted again once, for all the changes, by someone who can already decrypt them:
`secrets reencrypt` (`mise secret-reencrypt`).

```bash
mise age-ls                                    # the keys, what they decrypt, the files to encrypt again
mise age-add alice=age1pq1... bob=age1pq1...   # people
mise age-add --cluster staging age1pq1...      # the key of a cluster (--replace: a new one)
mise age-rm alice                              # a person, or fluxcd_<env>
mise secret-reencrypt                          # then commit .sops.yaml and the encrypted files
```

```
NAME           TYPE      KEY                   ACCESS                TO ENCRYPT
joseph (you)   person    age1pq1a3eeg…wky4nl   prod, staging, code   -
alice          person    age1pq1gk3s9…qqz8qs   prod, staging, code   12 files
fluxcd_prod    cluster   age1pq1wwgyd…0l88dc   prod                  -
```

**Add a person**: they create their key, then `mise age-add <name>=<public key>` and open a pull
request. Its CI fails until the files are encrypted for them ("encrypted for other age
recipients than .sops.yaml"): someone whose key is in `.sops.yaml` runs `mise secret-reencrypt`
on the branch and pushes. Nothing is decrypted on the disk: the files keep their data key, only
their recipients change in the diff (`sops updatekeys`).

**Remove one**: `mise age-rm <name>` prints what they could decrypt, then `mise
secret-reencrypt` encrypts the files with a new data key (`sops rotate`): the values change in
the diff, and the old data key decrypts nothing written from now on. The person removed still
has the old versions in the git history: change the values they knew (`mise unsops`, change,
`mise sops`). `age-rm` refuses to remove the last person of a rule, who alone could decrypt its
files.

**The key of a cluster**: `mise age-add --cluster <env> <public key>` adds it to the rule of the
Secrets of `<env>`, the rule added for a new environment (its directory in `cdk8s-secrets/`, or
in `ENVIRONMENTS`). A new key for a cluster (the `sops-age` Secret replaced): `--replace`.

**A key of `init`** is named `recipient_<n>` (unless `--age-recipient <name>=<key>`):
`secrets age rename recipient_1 joseph` names it, nothing to encrypt again (a cluster too:
`rename fluxcd_kubernetes_1 fluxcd_prod`).

Post-quantum keys only: a classic key (`age1...`, `ssh-ed25519`) needs `--allow-classic`, and
`secrets check` warns about it. `secrets age` manages a `.sops.yaml` written as `init` writes it:
it refuses another one (a rule for several environments, a recipient instead of an alias, PGP or
KMS keys), which stays to edit by hand.

## Checks

`secrets check` fails on:

- an age private key, anywhere (classic or post-quantum);
- a file of `src/secrets/` that is committed;
- an encrypted file that is not (no `sops.mac`), a value left in clear, or a file encrypted for
  other recipients than the ones of `.sops.yaml`;
- a `Secret` in clear in any YAML file (except the vendored Helm templates);
- a `KubeSecret`, `SharedSecret` or `RegistryPullSecret` in the code outside `src/secrets/`,
  `src/secrets.example/` (examples with fake values) and `src/imports/`: it would be synthesized
  in clear;
- a `.sops.yaml` that sops cannot load; written as `secrets age` writes it, a person missing
  from a rule, or the key of a cluster in another rule than the one of its environment (a
  warning: a classic key, a key in no rule).

The pre-commit hook runs it on the staged files, for example in `.githooks/pre-commit`
(enabled by `git config core.hooksPath .githooks`). When the commit has an encrypted file, it
also fails on an encrypted file `encrypt` wrote and left out of the commit (untracked, changed
or deleted, not staged): the code of an app committed without its Secrets passes the CI, but
its Secrets are never deployed. The CI cannot see it: without a key, it cannot tell the code
of an app from a helper.

```bash
#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)/cdk8s"
exec npx cdk8s-gitops secrets check --staged
```

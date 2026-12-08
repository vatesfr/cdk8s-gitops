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
Secret, see [Flux](flux.md)).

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
to both. Its type, as `kubectl create secret <type>`:

- `generic` (the default): values, a `KubeSecret`;
- `docker-registry`: image pull credentials, a `RegistryPullSecret`;
- `tls`: a certificate and its private key (`kubernetes.io/tls`, `tls.crt` and `tls.key`).

It writes nothing if the app already has secrets, in `src/secrets/` or encrypted
(`secrets decrypt` first). Then set the values and encrypt.

`SharedSecret` is the same Secret in several namespaces. `RegistryPullSecret` is an image pull
Secret (`dockerConfigJson`).

## Commands

```bash
npx cdk8s-gitops secrets new [<type>] <app>         # the file of an app, from its example
npm run build && npx cdk8s-gitops secrets encrypt   # after a change of src/secrets/ (--prune: delete what was removed)
npx cdk8s-gitops secrets decrypt                    # after a pull (--force: discard your local changes)
npx cdk8s-gitops secrets check                      # in the CI: nothing in clear (no key needed)
npx cdk8s-gitops secrets check --staged             # in the pre-commit hook: the same, on the staged files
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
  - &cluster_prod age1...   # its private key: the sops-age Secret of the cluster, created by hand
  - &team age1...
creation_rules:
  - path_regex: cdk8s-secrets/prod/.*\.yaml$
    encrypted_regex: ^(data|stringData)$
    age: [*cluster_prod, *team]
  - path_regex: cdk8s/secrets/.*\.sops$
    age: [*team]
```

Use post-quantum keys (`age-keygen -pq`, see [Getting started](getting-started.md#2-create-your-age-key)).
After a change of the recipients, `secrets encrypt` re-encrypts every file.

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
- a `.sops.yaml` that sops cannot load.

The pre-commit hook runs it on the staged files, for example in `.githooks/pre-commit`
(enabled by `git config core.hooksPath .githooks`):

```bash
#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)/cdk8s"
exec npx cdk8s-gitops secrets check --staged
```

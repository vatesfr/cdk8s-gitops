# 6. A secret (15 min)

The message of the podinfo page will come from a Secret. Secrets are **cdk8s code too**,
written in clear on the workstation, committed encrypted only:

```
cdk8s/src/secrets/<app>.ts          the code, in clear: gitignored, never committed
cdk8s/secrets/<app>.ts.sops         the same code, encrypted as a whole: for the team
cdk8s-secrets/prod/<app>/*.yaml     the rendered Secrets, values encrypted: for Flux
```

![The workflow of the secrets: mise secret-new writes src/secrets/<app>.ts, in clear on your workstation; mise sops encrypts it into secrets/<app>.ts.sops (the code, for the people) and cdk8s-secrets/<env>/<app>/ (the Secrets, for the clusters), committed; after the merge, Flux decrypts and applies them; mise unsops decrypts the code back after a pull](../images/secrets-workflow.svg)

## Write the secret

```bash
mise secret-new podinfo
```

```
Created src/secrets.example/podinfo.ts (commit it) and src/secrets/podinfo.ts: generic
Added SECRETS.podinfo to src/config.ts, for the charts
```

Both files hold a Secret `podinfo` with one key, `password: "change-me"`, named from `SECRETS`
(`name: SECRETS.podinfo`): `SECRETS` in `cdk8s/src/config.ts` holds the names of the Secrets,
for the charts that use them. Replace that key with `message`, the one podinfo will read:

- in `cdk8s/src/secrets/podinfo.ts`, the real value:

  ```ts
  stringData: { message: "This message comes from a Secret encrypted with sops" }
  ```

- in `cdk8s/src/secrets.example/podinfo.ts`, the committed example, a fake value:
  `stringData: { message: "change-me" }`.

## Read it in the app

In `cdk8s/src/charts/podinfo.ts`, type `extraEnvs` with the `EnvVar` of the API (`[]` in the
`values.yaml` of the chart: any item), as the security contexts in module 5, and replace
`ui.message` with an environment variable read from the Secret:

```ts
import { NAMESPACES, SECRETS } from "../config";
// ...
import { EnvVar, PodSecurityContext, SecurityContext } from "../imports/k8s";

type Values = Omit<
  DeepPartial<PodinfoValues>,
  "podSecurityContext" | "securityContext" | "extraEnvs"
> & {
  podSecurityContext?: PodSecurityContext;
  securityContext?: SecurityContext;
  extraEnvs?: EnvVar[];
};
// ...
        ui: { color: "#34577c" },
        // the message of the page, from the Secret podinfo (cdk8s/src/secrets/podinfo.ts)
        extraEnvs: [
          {
            name: "PODINFO_UI_MESSAGE",
            valueFrom: { secretKeyRef: { name: SECRETS.podinfo, key: "message" } }
          }
        ],
```

Nothing to declare in `cdk8s/src/main.ts`: the synth sees that podinfo uses a Secret of
`cdk8s-secrets/prod/`, and makes its Kustomization wait for the Kustomization `secrets`.

## Encrypt, check, commit

**The pre-commit hook first.** The secret is still in clear: try to commit it.

```bash
git add -f cdk8s/src/secrets/podinfo.ts && git commit -m "oops"
```

```
ERROR: cdk8s/src/secrets/podinfo.ts: plain secret code, must stay gitignored (encrypt it with 'cdk8s-gitops secrets encrypt')
Commit refused: encrypt with 'cdk8s-gitops secrets encrypt' and stage the encrypted files.
```

```bash
git reset
mise format                     # Prettier, after editing by hand
mise sops
```

```
Encrypted secrets/podinfo.ts.sops
Encrypted ../cdk8s-secrets/prod/podinfo/Secret.podinfo.k8s.yaml
Deleted the code in clear: src/secrets/podinfo.ts
```

Once encrypted, the code in clear is deleted: gitignored, it would still be found by an editor
extension, a backup or an agent reading the directory.

```bash
cat cdk8s-secrets/prod/podinfo/Secret.podinfo.k8s.yaml
```

Only the value is encrypted: the name, the namespace and the keys stay readable in a review.

```yaml
metadata:
    name: podinfo
    namespace: podinfo
stringData:
    message: ENC[AES256_GCM,data:vtKhqiNoWT53...,type:str]
sops:
    age: ...                     # encrypted for you and for the cluster
```

Then:

```bash
mise synth && git add -A && mise ci
git commit -m "feat(podinfo): its message from a Secret" && git push
flux reconcile source git fluxcd-config
flux get kustomizations              # secrets, then podinfo
kubectl -n podinfo get secret podinfo -o jsonpath='{.data.message}' | base64 -d
kubectl -n podinfo port-forward svc/podinfo 9898:9898     # the new message
```

Flux decrypted the Secret with the key `sops-age` of the cluster. podinfo waited for it: in
`cdk8s-dist/prod/fluxcd-git/Kustomization.podinfo.k8s.yaml`, the synth wrote

```yaml
  dependsOn:
    - name: namespaces
    - name: secrets
```

**Try** a typo in the name of the Secret, `SECRETS.podnifo`, then `mise synth`:

```
src/charts/podinfo.ts(34,56): error TS2551: Property 'podnifo' does not exist on type
'{ podinfo: string; }'. Did you mean 'podinfo'?
```

The compiler knows the names of `SECRETS`. Now the name as a string, `name: "podnifo"`, as a
chart or a value written by hand would have it:

```
Error: Secrets used that nothing creates (neither ../cdk8s-secrets/prod, nor a Secret or a Certificate of ../cdk8s-dist/prod, nor externalSecrets):
  podinfo: Deployment podinfo/podinfo uses podinfo/podnifo
Removed (secrets remove) or misspelled: fix the code using it. Created by an operator or by hand: add it to externalSecrets ("<namespace>/<name>")
```

Put `SECRETS.podinfo` back. The names of the Secrets are not encrypted: the synth checks them without a
key. A Secret that an operator or a person creates goes in `externalSecrets`, in the call of
`fluxApps` of `main.ts`.

## Change a value

What there is, without a key: the names and the keys of the Secrets are not encrypted.

```bash
mise secret-ls
```

```
APP       IN CLEAR   SECRETS
podinfo   no         prod: podinfo/podinfo (message)
```

The daily way to change a value: decrypt the code of this app only, change it, encrypt it (and
delete it) again. With the shell completion of mise, `mise unsops <TAB>` completes the apps.

```bash
mise unsops podinfo
```

```
Decrypted src/secrets/podinfo.ts
```

Change the message in `cdk8s/src/secrets/podinfo.ts`; `mise secret-ls` now shows
`yes, differs from the encrypted code`. Then:

```bash
mise sops
```

```
Encrypted secrets/podinfo.ts.sops
Encrypted ../cdk8s-secrets/prod/podinfo/Secret.podinfo.k8s.yaml
Deleted the code in clear: src/secrets/podinfo.ts
```

The diff shows the Secret changed only. `mise sops` does not need the other secrets in clear: it
decrypts them for the synth, and deletes them after. Commit, push, `flux reconcile source git
fluxcd-config`: the pods read their environment when they start,
`kubectl -n podinfo rollout restart deployment podinfo` shows the new message.

## In a team

A teammate decrypts what they change, `mise unsops <app>`, if their key is in `.sops.yaml`.
Add one, with a key made for the exercise (theirs: the public key they send you):

```bash
age-keygen -pq -o ~/training/teammate.agekey
mise age-add teammate="$(grep -o 'age1pq1[0-9a-z]*' ~/training/teammate.agekey | head -n 1)"
mise age-ls
```

```
NAME          TYPE      KEY                   ACCESS       TO ENCRYPT
me (you)      person    age1pq1...            prod, code   -
fluxcd_prod   cluster   age1pq1...            prod         -
teammate      person    age1pq1...            prod, code   2 files
```

`age-add` only changes `.sops.yaml`, no key needed: a newcomer adds their own key in a pull
request. The files are encrypted for it by someone who can already decrypt them, you:

```bash
mise secret-reencrypt
```

```
Encrypted again cdk8s/secrets/podinfo.ts.sops (a key added)
Encrypted again cdk8s-secrets/prod/podinfo/Secret.podinfo.k8s.yaml (a key added)
2 files encrypted again: commit them with .sops.yaml
```

Nothing in clear on the disk, and the values are the same in `git diff`: only the recipients
changed. Remove them:

```bash
mise age-rm teammate
```

```
Removed teammate from .sops.yaml
What they could decrypt, which the git history keeps: change these values once encrypted again
  the code of the secrets: podinfo
  the Secrets of prod: podinfo/podinfo
```

`mise secret-reencrypt` would now encrypt the files with a new data key; the values they knew
are to change. It was an exercise: `git restore .sops.yaml cdk8s/secrets cdk8s-secrets`.

- No copy in clear, so no old copy after a pull. With `mise sops --keep` (to change it again
  right away), `mise unsops` after a pull: an old copy in clear would be encrypted again, its
  old values back.

Next: [7. Custom resources](07-crds.md).

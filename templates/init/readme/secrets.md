## Secrets

Written as cdk8s code in `{{projectDir}}/src/secrets/` (gitignored, see `src/secrets.example/`;
{{secretNew}} starts one),
encrypted with sops for the recipients of `.sops.yaml`: `mise sops` (the code in
`{{projectDir}}/secrets/`, the Secrets in `cdk8s-secrets/<cluster>/`), `mise unsops` to get the code back.
Each cluster decrypts its own Secrets only (its rule in `.sops.yaml`).
Never commit a secret in clear{{hookRefuses}}.
Adding, changing, reading a secret: [Secrets]({{packageUrl}}/blob/main/docs/secrets.md).

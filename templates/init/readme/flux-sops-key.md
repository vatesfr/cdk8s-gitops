3. The age private key of the cluster (`age-keygen -pq`: post-quantum): the Secret `sops-age` of `flux-system` (`age.agekey`),
   its public key added to the `cdk8s-secrets/<cluster>/` rule of `.sops.yaml` (`mise age-add --cluster <cluster> <public key>`),
   then `mise secret-reencrypt` (the Secrets encrypted again for it).

# Configuration

A project changes the defaults in the `cdk8s-gitops` field of its `package.json`. The paths are
relative to the cdk8s project, the working directory of the commands (`root` of the
configuration: the directory of `loadConfig(dir)`, not a key of `package.json`). An unknown key,
or a value of another type (a number for a path), fails, so a typo is not silently ignored.

```json
{ "cdk8s-gitops": { "crdSourceDir": "../cdk8s-dist/dev" } }
```

| Key | Default | |
| --- | --- | --- |
| `chartsFile` | `charts.yaml` | what is vendored (see [Project setup](project.md#chartsyaml)) |
| `vendorDir` | `vendor` | |
| `vendorConfigFile` | `src/config-vendor.ts` | |
| `imagesLockFile` | `images.lock.yaml` | the digests of the images ([`pin-images`](commands.md#pin-images)); without it, nothing pinned |
| `helmValuesTypesDir` | `src/imports/helm-values` | emptied by `vendor` |
| `distDir` | `../cdk8s-dist` | the synthesized manifests, all environments |
| `crdSourceDir` | `../cdk8s-dist/prod` | the environment whose `<app>-crds/` are imported and checked by `kubeconform`. A list when the environments have different apps (a CRD found in several: the first one) |
| `cdk8sFile` | `cdk8s.yaml` | |
| `synthCommand` | `npm run synth` | run by `check-synth` |
| `secretsDir` | `src/secrets` | the code of the secrets, in clear (gitignored) |
| `encryptedSecretsDir` | `secrets` | the same code, encrypted |
| `secretsDistDir` | `../cdk8s-secrets` | the encrypted Secrets, all environments |
| `compiledSecretsDir` | `lib/secrets` | `secretsDir` compiled by the build: synthesized by `secrets encrypt`, then deleted |
| `buildCommand` | `npm run build` | run by `secrets encrypt` to compile the code of the secrets, once it has decrypted what is not in clear |
| `environmentsModule` | `lib/environments.js` | the compiled module exporting `ENVIRONMENTS` |
| `versionsFile` | `src/versions.ts` | the versions set in code (`check-versions`, if it exists) |
| `renovateFile` | `../renovate.json` | its custom managers (`check-versions`) |
| `miseFile` | `../mise.toml` | its `kubectl` (`check-versions`, if pinned) |
| `chartsDir` | `src/charts` | the charts of the apps (`new`) |
| `namespacesFile` | `src/config.ts` | its `NAMESPACES` object (`new`) |
| `appRegistrations` | `APPS` of `src/main.ts` | where `new` adds an app (see [new](commands.md#new)) |
| `ciSteps` | format, lint, test, the checks | the steps of `ci` (see [ci](commands.md#ci)) |
| `clusterScopedKinds` | `[]` | the kinds of cluster-scoped custom resources whose CRD another project installs (see [check-namespaces](commands.md#check-namespaces)) |

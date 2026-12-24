# Contributing

Issues and pull requests are welcome. For a larger change, open an issue first to agree on the
approach. A vulnerability goes through [SECURITY.md](SECURITY.md), never a public issue.

## Development

The tools (node, helm, kubeconform, sops, age) are pinned in `mise.toml`:

```bash
mise install       # the tools
mise run install   # npm ci
mise run ci        # format, lint, build, test: what the CI runs
```

`charts.schema.json`, the JSON Schema of `charts.yaml`, comes from its spec in
`src/charts-yaml.ts`: after a change of it, `mise run charts-schema` writes it again (a test
compares them). `flux-schemas.json`, the JSON schemas of the Flux kinds the package generates
for `kubeconform`, comes from the CRDs of `FLUX_VERSION` (`src/flux-schemas.ts`): after a bump of
it (a pull request of Renovate), `mise run flux-schemas` writes it again (a test compares its
version).

The tests need no network nor cluster: they render a local chart, encrypt with a throwaway age
key and fake the APIs (registries, Gitea).

`mise run e2e` (the job `e2e` of the CI) follows the [Getting started](docs/getting-started.md)
with the package as npm packs it: `init`, then the steps it prints, a Helm chart, a secret, the
CI of the generated project. It needs the network, and keeps the project in a temporary
directory when it fails.

## Pull requests

- One subject per pull request, with its tests and its entry in `CHANGELOG.md` (under the next
  version: what changes for a project using the package, and how to upgrade if it must change).
- A new export goes in `src/index.ts` (or `src/tooling.ts`), in the API reference of
  `docs/README.md` and in the lists of `test/exports.test.ts`: the rest of `src/` is internal.
  A renamed export keeps its old name, `/** @deprecated use <new name> */`, until the next
  major version.
- [Conventional commits](https://www.conventionalcommits.org) with a scope: `feat(vendor): …`,
  `fix(secrets): …`; `!` for a change a project must adapt to.
- Code, comments and docs in English. A comment says why, the README what a project gets.
- `mise run ci` passes.

## Dependencies

Renovate (`renovate.json`, run every Monday by `.github/workflows/renovate.yaml` with the token
of a bot) opens a pull request per update, 3 days after its release, never merged
automatically. It bumps the packages, the tools of `mise.toml`, the actions (pinned by digest),
and the versions a project gets from `init` or a cluster runs (the image of the exporter): a
constant with a `// renovate: datasource=... depName=...` comment right above it, in
`src/init/versions.ts` or `src/pinned-images-exporter.ts`, and the actions of the workflows of
`templates/init/`. What reaches a project (`fix(deps)`,
`fix(init)`, `fix(images)`) gets its entry in `CHANGELOG.md` before the merge: push it on the
branch of the pull request.

## Releasing

For the maintainers:

1. In a pull request: the new version in `package.json`
   (`npm version <x.y.z> --no-git-tag-version`) and its entry in `CHANGELOG.md`.
2. Once merged, tag the merge commit: `git tag v<x.y.z> && git push origin v<x.y.z>`.
3. The `Publish` workflow checks that the tag is the version of `package.json`, runs the checks
   and stages the package on npmjs.com with its
   [provenance](https://docs.npmjs.com/generating-provenance-statements), through
   [trusted publishing](https://docs.npmjs.com/trusted-publishers) (no token: npmjs trusts
   `publish.yaml` of `vatesfr/cdk8s-gitops`, for `npm stage publish` only).
4. A maintainer approves the [staged version](https://docs.npmjs.com/staged-publishing), with
   2FA: on npmjs.com, the Staged Packages tab of the package, or `npm stage list` then
   `npm stage approve <id>`. It is public once approved.

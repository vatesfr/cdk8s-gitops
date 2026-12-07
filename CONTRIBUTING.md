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

The tests need no network nor cluster: they render a local chart, encrypt with a throwaway age
key and fake the APIs (registries, Gitea).

## Pull requests

- One subject per pull request, with its tests and its entry in `CHANGELOG.md` (under the next
  version: what changes for a project using the package, and how to upgrade if it must change).
- [Conventional commits](https://www.conventionalcommits.org) with a scope: `feat(vendor): …`,
  `fix(secrets): …`; `!` for a change a project must adapt to.
- Code, comments and docs in English. A comment says why, the README what a project gets.
- `mise run ci` passes.

Releases are made by the maintainers (README, Releasing).

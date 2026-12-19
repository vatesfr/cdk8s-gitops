# AGENTS.md

For coding agents working on this repository. [CONTRIBUTING.md](CONTRIBUTING.md) has the
development setup, the pull request rules (tests, `CHANGELOG.md`, exports, conventional commits)
and the release; read it first. This file adds the rules that the code follows but that are easy
to drift from. A change of one of these rules changes this file in the same pull request; a rule
that matters is also enforced by a tool (a lint rule, a test, `run.sh`) where it can be.

## The principle

The diff of a pull request is exactly what changes in the cluster. `cdk8s-dist/` is always the
render of the code, and every check (`check-synth`, `check-vendor`, `check-namespaces`, Pod
Security, `secrets check`) exists to keep it so. A change must never let something pass silently:
an unknown key, a typo, a missing path, an undeclared file fails, with a message that says how
to fix it.

## Architecture

- **Runtime and tooling.** `src/index.ts` exports the constructs (loaded by the synth of a
  project); `src/tooling.ts` exports the commands. A construct never imports a tooling module. A
  new tooling module goes in the `TOOLING` list of `eslint.config.js`, which enforces it.
- **Compute, then write.** A command computes its changes first (`path -> content`, the messages
  to print), fails before writing anything if it must, then writes: see `newAppChanges`,
  `initFiles`, `encryptPlain`. A transformation of a file is a pure function, text in, text (or
  `undefined`: nothing to change) out: see `upgradeMiseToml`, `upgradeVscodeFile`.
- **Output.** A function returns its messages, or, when it reports as it goes (a download, a
  file encrypted), writes them to the `reporter` of its options (`report.ts`, the console by
  default). Only the entry points (`cli.ts`, `automerge-cli.ts`, the exporter) use the console:
  the rule `no-console` of ESLint enforces it.
- **External commands.** Through `process.ts` (`runProcess`, `runShell`, `processOutput`,
  `runProcessAsync`), or the adapters built on it (`git.ts`, `sops.ts`): never `child_process`
  in another module, but `automerge-cli.ts` (kept to the modules of node: it holds the token)
  and `cilium-preflight.ts` (runtime, its runner a parameter).
- **The working directory.** Pass the project (`ProjectConfig`, its `root`) explicitly; do not
  add a new dependency on `process.cwd()`.
- **Parameters.** The options of a function are an object (`vendor(config, { force })`), never
  positional booleans; what it is given to run with (`sops`, `reporter`, `fetchFn`, `run`) goes
  in it too, with its default.
- **The secrets** (`src/secrets/`): one module per command, and a `SecretsContext` (the project,
  the paths of its secrets, sops, the reporter) built once by each exported function from its
  options, then passed to the internal ones. A new function of the secrets takes the context.
- **Editing the code of a project** (`new`, `secrets new`): only through `source-edit.ts`
  (`addObjectEntry`, `addArrayEntry`, `addImport`, `hasObjectKey`). Do not write another regex
  over TypeScript.

### Ports where the infrastructure costs, not a hexagon

The code is not hexagonal, and is not meant to become so: for a CLI of this size, a port for
every file read would add indirection for little gain, and the tests use real temporary
directories and a throwaway age key. It is a functional core in an imperative shell:

- **Plan, then apply.** Read the state, compute a plan in a pure function that takes the state
  as data, apply it last. `planEncryption(config, files)` is the model: it gets the files as a
  `SecretsFiles` value and returns an `EncryptionPlan`, which `encryptPlain` applies. A new
  command with logic follows it; `fs` stays direct in the shell.
- **A port for an infrastructure that is costly to run in a test or may change**: an interface,
  its adapters, injected with a default. `ForgeApi` (Gitea, GitHub, `fetch` injected) is the
  model, as `Sops` (`sops.ts`: the secrets take another in `SecretsOptions.sops`, a test a fake
  one), `checkImage(image, fetchFn)` and `runCi(config, { run })`. The other external commands
  (git, helm, kubeconform) run through `process.ts`, without a port: the tests run them.
- **The core returns, the CLI prints** (see Output above): it is the inbound adapter.

## Configuration and generated files

- A new key of the `cdk8s-gitops` field of `package.json`: in `ProjectConfig`, `DEFAULT_CONFIG`
  and `KEY_SHAPES` (`src/config.ts`), and in the docs. Unknown keys fail.
- A change of the spec of `charts.yaml` (`src/charts-yaml.ts`): `mise run charts-schema` writes
  `charts.schema.json` again (a test compares them).
- Typed values of a chart: a value that is `{}` or `[]` in its `values.yaml` is typed
  `{ [k: string]: unknown }` or `unknown[]`, which accepts any key. Replace it with `Omit<...> &
  { key?: Type }`, never complete it with `&` alone: the typos would pass.

## `init` and `upgrade`

- What `init` writes and a project does not own (the tasks of `mise.toml`, the preset tag of
  `renovate.json`, the security fixes of the CI workflow, `.vscode/`) is brought up to date by
  `upgrade`. A new file of that kind needs both.
- `upgrade` reads the options of a project from its files (`.sops.yaml`, `.githooks/`,
  `.vscode/`): it never adds a part the project left out (`init --no-...`), unless a flag asks
  for it.
- Renovate runs `upgrade` in its pull requests: `upgrade` must not fail on what a project
  customized. It keeps the values of the project, and says what it left as it was.
- A new option of `init`: in `InitOptions`, `INIT_ARGS`, the help of `cli.ts`, the table of
  `docs/getting-started.md`, and every `InitOptions` literal of the tests.

## Documentation and the training

- The docs are in `docs/`, in English. The training (`docs/training/`) is played end to end by
  `docs/training/ci/run.sh`, which checks the outputs and errors the modules quote, often to the
  line and column. A change of an output, an error message or a generated file quoted in the
  training changes `run.sh` too.
- The training runs on the **published** version of the package (the one of
  `02-repository.md`). A feature of the next version goes in the training only in the commit
  that moves it to that version (`docs(training): play it on x.y.z`).
- `run.sh` empties `$TRAINING_DIR` (default `~/training`) and writes an age key to
  `~/.config/sops/age/` if there is none: run it with `TRAINING_DIR` and `HOME` set to a
  throwaway directory, `ci/run.sh --no-cluster` without a kind cluster.

## Commits

- Conventional commits with a scope (`feat(new-secret): …`), the body saying why. No
  `Co-Authored-By` trailer.
- The entry of `CHANGELOG.md` under `## Unreleased`, in the same commit as the change, with what
  a project must do to upgrade when it must.

## Checking a change

- `mise run ci`: format, lint, build, tests. They need no network.
- A change of `init`, `new`, `secrets` or of a generated file: `mise run e2e` too (network).
- A change quoted by the training: `docs/training/ci/run.sh --no-cluster` (see above).
- Never run a command of the package (`upgrade`, `init`, `secrets ...`) from the root of this
  repository to try it: it acts on the repository it runs in. Use a throwaway directory.

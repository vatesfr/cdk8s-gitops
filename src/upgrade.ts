import * as fs from "fs";
import * as path from "path";
import { Document, isMap, isScalar, isSeq, Pair, parseDocument, Scalar, YAMLMap } from "yaml";
import { PLATFORMS } from "./forge";
import { repositoryRoot } from "./git";
import { MiseTask, miseTasks } from "./init/mise";
import { HOOKS_DIR, SOPS_FILE } from "./init/repository";
import { upgradeVscodeFile, vscodeFiles, VSCODE_DIR } from "./init/vscode";
import { ciWorkflowFile } from "./init/workflows";
import { packageVersion, presetReference } from "./renovate-preset";
import { errorMessage } from "./util";

// `upgrade`: an existing project gets what `init` of the installed version writes, for what a
// project does not change itself: the tasks of mise.toml, the tag of the Renovate preset in
// renovate.json (the installed version, as check-versions requires: Renovate bumps it with the
// package, a bump by hand did not), and the fixes of security of the CI workflow (the checkout
// of the automerge job). The rest (charts.yaml, src/, the rest of the workflows and of
// renovate.json) is the project's own, its changes in the CHANGELOG ("Upgrading").

// What upgradeMiseToml changed: the tasks rewritten and the tasks added
export interface MiseTomlUpgrade {
  readonly content: string;
  readonly updated: readonly string[];
  readonly added: readonly string[];
}

const HEADER = /^\s*\[/;
const TASK_HEADER = /^\s*\[tasks\.([\w-]+)\]\s*(#.*)?$/;
// a line that belongs to the next section: a comment or a blank line before its header
const LEADING = /^\s*(#.*)?$/;

// The tasks of `tasks` in `content` (a mise.toml) replaced by their section, those missing
// added at the end. Everything else is kept as written: the tools, the other tasks (the
// project's own), the comments (those right above a header go with the next section).
export function upgradeMiseToml(content: string, tasks: readonly MiseTask[]): MiseTomlUpgrade {
  const lines = content.split("\n");
  const byName = new Map(tasks.map((t) => [t.name, t]));
  const out: string[] = [];
  const updated: string[] = [];
  const seen = new Set<string>();

  let i = 0;
  while (i < lines.length) {
    const match = TASK_HEADER.exec(lines[i]);
    const task = match ? byName.get(match[1]) : undefined;
    if (!task) {
      out.push(lines[i++]);
      continue;
    }
    // the section: up to the next header, without the comments and blank lines above it
    let end = i + 1;
    while (end < lines.length && !HEADER.test(lines[end])) end++;
    let last = end;
    while (last > i + 1 && LEADING.test(lines[last - 1])) last--;
    const section = lines.slice(i, last).join("\n") + "\n";
    const text = task.text;
    if (section !== text) updated.push(task.name);
    out.push(...text.replace(/\n$/, "").split("\n"));
    seen.add(task.name);
    i = last;
  }

  const missing = tasks.filter((t) => !seen.has(t.name));
  let result = out.join("\n");
  if (missing.length > 0) {
    result = result.replace(/\n*$/, "\n") + missing.map((t) => `\n${t.text}`).join("");
  }
  return { content: result, updated, added: missing.map((t) => t.name) };
}

// `content` (a renovate.json) with the preset of this package at the tag of `version`, the rest
// of the text unchanged; undefined when it is at it already, or does not extend the preset
export function upgradeRenovatePreset(content: string, version: string): string | undefined {
  const preset = presetReference(JSON.parse(content));
  if (preset === undefined || preset.version === version) {
    return undefined;
  }
  const ref = `${preset.ref.replace(/#.*$/, "")}#v${version}`;
  return content.replace(JSON.stringify(preset.ref), JSON.stringify(ref));
}

// The CI workflows init writes, one per forge
const CI_WORKFLOWS = PLATFORMS.map(ciWorkflowFile);

// The checkout of the base branch, for the automerge job
const BASE_REF = "ref: ${{ github.base_ref }}";

// The step of actions/checkout of the automerge job of a CI workflow (the job running
// cdk8s-gitops-automerge), if it has one
function automergeCheckout(doc: Document): YAMLMap | undefined {
  const jobs = doc.get("jobs");
  if (!isMap(jobs)) {
    return undefined;
  }
  for (const { value: job } of jobs.items) {
    const steps = isMap(job) ? job.get("steps") : undefined;
    if (!isSeq(steps)) {
      continue;
    }
    const maps = steps.items.filter((s): s is YAMLMap => isMap(s));
    if (maps.some((s) => String(s.get("run") ?? "").includes("cdk8s-gitops-automerge"))) {
      return maps.find((s) => /^actions\/checkout@/.test(String(s.get("uses") ?? "")));
    }
  }
  return undefined;
}

// The pair `key` of `map`
const pairOf = (map: YAMLMap, key: string): Pair | undefined =>
  map.items.find((p) => isScalar(p.key) && p.key.value === key);

// The column of the offset `at` of `text`, and the start of its line
const columnOf = (text: string, at: number): number => at - (text.lastIndexOf("\n", at - 1) + 1);
const lineStart = (text: string, at: number): number => text.lastIndexOf("\n", at - 1) + 1;
// The start of the line after the one of the offset `at`
function nextLine(text: string, at: number): number {
  const end = text.indexOf("\n", at);
  return end < 0 ? text.length : end + 1;
}

// `lines` inserted in `text` at the start of a line (`at`)
function insertLines(text: string, at: number, lines: readonly string[]): string {
  const before = at === text.length && !text.endsWith("\n") ? `${text}\n` : text.slice(0, at);
  return `${before}${lines.join("\n")}\n${text.slice(at)}`;
}

// `content` (a CI workflow) with its automerge job (the job running cdk8s-gitops-automerge)
// checking out the base branch: `ref: ${{ github.base_ref }}` added under `with:` of its
// actions/checkout step (0.26.0: before, the token that can merge ran the code of the pull
// request), the rest of the text unchanged: the YAML parsed to find where, the line inserted
// there. Undefined when it does already, or has no automerge job. Throws on a `ref` of another
// value (the project changed it) or a `with:` that is not a block: to fix by hand.
export function upgradeAutomergeCheckout(content: string): string | undefined {
  const doc = parseDocument(content);
  if (doc.errors.length > 0) {
    throw new Error(`not valid YAML: ${doc.errors[0].message}`);
  }
  const step = automergeCheckout(doc);
  if (step === undefined) {
    return undefined;
  }
  const pad = (n: number) => " ".repeat(n);
  const withPair = pairOf(step, "with");
  if (withPair === undefined) {
    // after the line of `uses:`, at its indentation
    const uses = pairOf(step, "uses")!;
    const keyStart = (uses.key as Scalar).range![0];
    const column = columnOf(content, keyStart);
    const valueEnd = (uses.value as Scalar).range![1];
    return insertLines(content, nextLine(content, valueEnd), [
      `${pad(column)}with:`,
      `${pad(column + 2)}${BASE_REF}`
    ]);
  }
  const options = withPair.value;
  const withStart = (withPair.key as Scalar).range![0];
  if (isScalar(options) && options.value === null) {
    // an empty `with:`: the ref under it
    const column = columnOf(content, withStart) + 2;
    return insertLines(content, nextLine(content, withStart), [`${pad(column)}${BASE_REF}`]);
  }
  if (!isMap(options) || options.flow) {
    throw new Error(`the with: of the checkout of its automerge job: ${BASE_REF} to add`);
  }
  const ref = options.get("ref");
  if (ref !== undefined) {
    if (`ref: ${ref}` === BASE_REF) {
      return undefined;
    }
    throw new Error(
      `its automerge job checks out ref: ${ref}: it must check out the base branch (${BASE_REF})`
    );
  }
  // first under `with:`, at the indentation of its keys
  const first = (options.items[0].key as Scalar).range![0];
  return insertLines(content, lineStart(content, first), [
    `${pad(columnOf(content, first))}${BASE_REF}`
  ]);
}

// Brings mise.toml, the preset of renovate.json, the automerge job of the CI workflow and
// .vscode/ up to date (check: only says what is not), the options read from the repository as
// init wrote it: sops with a .sops.yaml, the hooks with .githooks/pre-commit, VS Code with
// .vscode/ (`vscode`: created when missing, the way to add it to a project of an older init).
// Returns the lines to print and whether it is (or now is) up to date.
export interface UpgradeOptions {
  // Only say what is not up to date, write nothing
  readonly check?: boolean;
  // Create .vscode/ when it is missing
  readonly vscode?: boolean;
  // The repository (default: the one of the working directory)
  readonly root?: string;
  // The version of the package (default: the installed one)
  readonly version?: string;
}

export function upgrade(options: UpgradeOptions = {}): { ok: boolean; lines: string[] } {
  const {
    check = false,
    vscode = false,
    root = repositoryRoot(),
    version = packageVersion()
  } = options;
  const writes: { file: string; content: string }[] = [];
  const changes: string[] = [];
  // said, but not failing: what the project keeps as it is
  const notes: string[] = [];
  const sops = fs.existsSync(path.join(root, SOPS_FILE));

  const miseFile = path.join(root, "mise.toml");
  if (fs.existsSync(miseFile)) {
    const tasks = miseTasks({
      sops,
      hooks: fs.existsSync(path.join(root, HOOKS_DIR, "pre-commit"))
    });
    const { content, updated, added } = upgradeMiseToml(fs.readFileSync(miseFile, "utf8"), tasks);
    if (updated.length + added.length > 0) {
      writes.push({ file: miseFile, content });
      changes.push(
        ...updated.map((t) => `  mise.toml: task ${t} updated`),
        ...added.map((t) => `  mise.toml: task ${t} added`)
      );
    }
  }

  const renovateFile = path.join(root, "renovate.json");
  if (fs.existsSync(renovateFile)) {
    const content = upgradeRenovatePreset(fs.readFileSync(renovateFile, "utf8"), version);
    if (content !== undefined) {
      writes.push({ file: renovateFile, content });
      changes.push(`  renovate.json: the preset at v${version}`);
    }
  }

  // a repository without .vscode/ chose so (init --no-vscode), unless `vscode`
  if (vscode || fs.existsSync(path.join(root, VSCODE_DIR))) {
    for (const [name, wanted] of vscodeFiles({ sops })) {
      const file = path.join(root, name);
      if (!fs.existsSync(file)) {
        writes.push({ file, content: wanted });
        changes.push(`  ${name}: created`);
        continue;
      }
      try {
        const content = upgradeVscodeFile(fs.readFileSync(file, "utf8"), wanted);
        if (content !== undefined) {
          writes.push({ file, content });
          changes.push(`  ${name}: what it lacked added`);
        }
      } catch {
        notes.push(`  ${name}: not plain JSON (comments?), left as is: compare it with init's`);
      }
    }
  }

  // what upgrade cannot fix: to fix by hand
  const problems: string[] = [];
  for (const workflow of CI_WORKFLOWS) {
    const file = path.join(root, workflow);
    if (!fs.existsSync(file)) {
      continue;
    }
    try {
      const content = upgradeAutomergeCheckout(fs.readFileSync(file, "utf8"));
      if (content !== undefined) {
        writes.push({ file, content });
        changes.push(`  ${workflow}: the automerge job checks out the base branch`);
      }
    } catch (err) {
      problems.push(`  ${workflow}: ${errorMessage(err)}`);
    }
  }
  const byHand = problems.length > 0 ? ["To fix by hand:", ...problems] : [];

  const kept = notes.length > 0 ? ["Kept:", ...notes] : [];

  if (changes.length === 0) {
    return byHand.length > 0
      ? { ok: false, lines: [...byHand, ...kept] }
      : {
          ok: true,
          lines: ["mise.toml, renovate.json, the CI workflow and .vscode/ are up to date", ...kept]
        };
  }
  if (check) {
    return {
      ok: false,
      lines: ["Not up to date (run `cdk8s-gitops upgrade`):", ...changes, ...byHand, ...kept]
    };
  }
  for (const w of writes) {
    fs.mkdirSync(path.dirname(w.file), { recursive: true });
    fs.writeFileSync(w.file, w.content);
  }
  return {
    ok: byHand.length === 0,
    lines: ["Upgraded:", ...changes, ...byHand, ...kept, "Check the diff, then commit it."]
  };
}

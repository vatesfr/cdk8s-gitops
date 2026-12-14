import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { MiseTask, miseTasks } from "./init";
import { packageVersion, presetReference } from "./renovate-preset";

// `upgrade`: an existing project gets what `init` of the installed version writes, for what a
// project does not change itself: the tasks of mise.toml, the tag of the Renovate preset in
// renovate.json (the installed version, as check-versions requires: Renovate bumps it with the
// package, a bump by hand did not), and the fixes of security of the CI workflow (the checkout
// of the automerge job). The rest (charts.yaml, src/, the rest of the workflows and of
// renovate.json) is the project's own, its changes in the CHANGELOG ("Upgrading").

// What upgradeMiseToml changed: the tasks rewritten and the tasks added
export interface MiseTomlUpgrade {
  readonly content: string;
  readonly updated: string[];
  readonly added: string[];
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
const CI_WORKFLOWS = [".gitea/workflows/ci.yaml", ".github/workflows/ci.yaml"];

// The checkout of the base branch, for the automerge job
const BASE_REF = "ref: ${{ github.base_ref }}";

const indentOf = (line: string) => line.length - line.trimStart().length;
// a line that ends no block: blank, or a comment
const blankOrComment = (line: string) => /^\s*(#.*)?$/.test(line);

// The end of the block starting at `start`: the next line indented `indent` or less (blank
// lines and comments aside)
function blockEnd(lines: readonly string[], start: number, indent: number): number {
  let end = start + 1;
  while (end < lines.length && (blankOrComment(lines[end]) || indentOf(lines[end]) > indent)) {
    end++;
  }
  return end;
}

// `content` (a CI workflow) with its automerge job (the job running cdk8s-gitops-automerge)
// checking out the base branch: `ref: ${{ github.base_ref }}` added under `with:` of its
// actions/checkout step (0.26.0: before, the token that can merge ran the code of the pull
// request), the rest of the text unchanged. Undefined when it does already, or has no automerge
// job. Throws on a `ref` of another value: the project changed it, to fix by hand.
export function upgradeAutomergeCheckout(content: string): string | undefined {
  const lines = content.split("\n");
  const run = lines.findIndex((l) => !blankOrComment(l) && l.includes("cdk8s-gitops-automerge"));
  const jobs = lines.findIndex((l) => /^jobs:\s*(#.*)?$/.test(l));
  if (run < 0 || jobs < 0 || run < jobs) {
    return undefined;
  }
  // the job: the last header at the indentation of the jobs before the command
  const jobIndent = indentOf(lines.slice(jobs + 1).find((l) => !blankOrComment(l)) ?? "");
  let job = run;
  while (job > jobs && (blankOrComment(lines[job]) || indentOf(lines[job]) !== jobIndent)) {
    job--;
  }
  const jobEnd = blockEnd(lines, job, jobIndent);
  const uses = lines
    .slice(job, jobEnd)
    .findIndex((l) => /^\s*(- )?uses:\s*["']?actions\/checkout@/.test(l));
  if (uses < 0) {
    return undefined;
  }
  const usesLine = job + uses;
  // the keys of the step: at the indentation of `uses`, after the "- " of the list item
  const keyIndent =
    indentOf(lines[usesLine]) + (lines[usesLine].trimStart().startsWith("- ") ? 2 : 0);
  let stepStart = usesLine;
  while (!lines[stepStart].trimStart().startsWith("- ")) stepStart--;
  const stepEnd = blockEnd(lines, stepStart, keyIndent - 2);
  const withLine = lines
    .slice(stepStart, stepEnd)
    .findIndex((l) => indentOf(l) === keyIndent && /^\s*(- )?with:\s*(#.*)?$/.test(l));
  const pad = (n: number) => " ".repeat(n);
  if (withLine < 0) {
    lines.splice(usesLine + 1, 0, `${pad(keyIndent)}with:`, `${pad(keyIndent + 2)}${BASE_REF}`);
    return lines.join("\n");
  }
  const withStart = stepStart + withLine;
  const withEnd = blockEnd(lines, withStart, keyIndent);
  const ref = lines.slice(withStart + 1, withEnd).find((l) => /^\s*ref:/.test(l));
  if (ref !== undefined) {
    if (ref.trim().replace(/\s+#.*$/, "") === BASE_REF) {
      return undefined;
    }
    throw new Error(
      `its automerge job checks out ${ref.trim()}: it must check out the base branch (${BASE_REF})`
    );
  }
  const child = lines.slice(withStart + 1, withEnd).find((l) => !blankOrComment(l));
  lines.splice(withStart + 1, 0, `${pad(child ? indentOf(child) : keyIndent + 2)}${BASE_REF}`);
  return lines.join("\n");
}

// The root of the repository: where init wrote mise.toml and renovate.json
function repositoryRoot(): string {
  return execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
}

// Brings mise.toml, the preset of renovate.json and the automerge job of the CI workflow up to
// date (check: only says what is not), the options of mise.toml read from the repository as
// init wrote it: sops with a .sops.yaml, the hooks with .githooks/pre-commit. Returns the lines
// to print and whether it is (or now is) up to date.
export function upgrade(
  check: boolean,
  root = repositoryRoot(),
  version = packageVersion()
): { ok: boolean; lines: string[] } {
  const writes: { file: string; content: string }[] = [];
  const changes: string[] = [];

  const miseFile = path.join(root, "mise.toml");
  if (fs.existsSync(miseFile)) {
    const tasks = miseTasks({
      sops: fs.existsSync(path.join(root, ".sops.yaml")),
      hooks: fs.existsSync(path.join(root, ".githooks/pre-commit"))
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
      problems.push(`  ${workflow}: ${(err as Error).message}`);
    }
  }
  const byHand = problems.length > 0 ? ["To fix by hand:", ...problems] : [];

  if (changes.length === 0) {
    return byHand.length > 0
      ? { ok: false, lines: byHand }
      : { ok: true, lines: ["mise.toml, renovate.json and the CI workflow are up to date"] };
  }
  if (check) {
    return {
      ok: false,
      lines: ["Not up to date (run `cdk8s-gitops upgrade`):", ...changes, ...byHand]
    };
  }
  writes.forEach((w) => fs.writeFileSync(w.file, w.content));
  return {
    ok: byHand.length === 0,
    lines: ["Upgraded:", ...changes, ...byHand, "Check the diff, then commit it."]
  };
}

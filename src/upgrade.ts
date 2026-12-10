import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { MiseTask, miseTasks } from "./init";

// `upgrade`: an existing project gets what `init` of the installed version writes, for the files
// a project does not change itself: the tasks of mise.toml. The others (charts.yaml, src/, the
// workflows, renovate.json) are the project's own, their changes in the CHANGELOG ("Upgrading").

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

// The root of the repository: where init wrote mise.toml
function repositoryRoot(): string {
  return execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
}

// Brings mise.toml up to date (check: only says what is not), its options read from the
// repository as init wrote it: sops with a .sops.yaml, the hooks with .githooks/pre-commit.
// Returns the lines to print and whether it is (or now is) up to date.
export function upgrade(check: boolean, root = repositoryRoot()): { ok: boolean; lines: string[] } {
  const file = path.join(root, "mise.toml");
  if (!fs.existsSync(file)) {
    return { ok: true, lines: ["No mise.toml (init --no-mise): nothing to upgrade"] };
  }
  const tasks = miseTasks({
    sops: fs.existsSync(path.join(root, ".sops.yaml")),
    hooks: fs.existsSync(path.join(root, ".githooks/pre-commit"))
  });
  const { content, updated, added } = upgradeMiseToml(fs.readFileSync(file, "utf8"), tasks);
  const changes = [
    ...updated.map((t) => `  task ${t}: updated`),
    ...added.map((t) => `  task ${t}: added`)
  ];
  if (changes.length === 0) {
    return { ok: true, lines: ["mise.toml is up to date"] };
  }
  if (check) {
    return {
      ok: false,
      lines: ["mise.toml is not up to date (run `cdk8s-gitops upgrade`):", ...changes]
    };
  }
  fs.writeFileSync(file, content);
  return {
    ok: true,
    lines: ["mise.toml upgraded:", ...changes, "Check the diff, then commit it."]
  };
}

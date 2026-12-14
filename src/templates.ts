import * as fs from "fs";
import * as path from "path";

// The templates of the files the tooling writes in a project: templates/ of the package, real
// files, the parts that vary as {{key}}.

// lib/ and src/ are both one level below the root of the package
const TEMPLATES_DIR = path.join(__dirname, "..", "templates");

// The content of `file` of templates/
export function readTemplate(file: string): string {
  return fs.readFileSync(path.join(TEMPLATES_DIR, file), "utf8");
}

// `template` with each {{key}} of `values` replaced by its value, an unknown key kept as is (a
// placeholder of another tool). A {{key}} alone on its line stands for whole lines (a section,
// another template): an empty value removes the line.
export function fillTemplate<K extends string>(
  template: string,
  values: Readonly<Record<K, string>>
): string {
  const lookup: Readonly<Record<string, string>> = values;
  return template.replace(/^\{\{(\w+)\}\}\n|\{\{(\w+)\}\}/gm, (m, line?: string, key?: string) => {
    const name = line ?? key!;
    if (!(name in lookup)) {
      return m;
    }
    const value = lookup[name];
    return line === undefined || value === "" || value.endsWith("\n") ? value : `${value}\n`;
  });
}

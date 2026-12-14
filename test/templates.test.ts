import { fillTemplate, readTemplate } from "../src/templates";

test("fillTemplate: a {{key}} in a line, an unknown one kept", () => {
  expect(fillTemplate("run: {{a}} ${{ github.sha }} {{b}}", { a: "x" })).toBe(
    "run: x ${{ github.sha }} {{b}}"
  );
});

test("fillTemplate: a {{key}} alone on its line stands for lines, none if empty", () => {
  const template = "start\n{{section}}\n{{none}}\nend {{name}}\n";
  expect(fillTemplate(template, { section: "a\nb\n", none: "", name: "n" })).toBe(
    "start\na\nb\nend n\n"
  );
  // its newline kept
  expect(fillTemplate(template, { section: "a", none: "", name: "n" })).toBe("start\na\nend n\n");
});

test("readTemplate: a file of templates/ of the package", () => {
  expect(readTemplate("init/workflows/ci.yaml")).toMatch(/^name: CI\n/);
});

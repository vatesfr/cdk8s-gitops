import * as fs from "fs";
import * as path from "path";
import {
  parseYamlDocuments,
  readJson,
  readYaml,
  readYamlObjects,
  walkFiles,
  withTempDir
} from "../src/files";
import { errorMessage, escapeRegExp, groupOf, isObject, mapInBatches } from "../src/util";

describe("withTempDir", () => {
  test("deleted once fn returns, its result returned", () => {
    let kept = "";
    const result = withTempDir("files-test-", (dir) => {
      kept = dir;
      fs.writeFileSync(path.join(dir, "f"), "x");
      return 42;
    });
    expect(result).toBe(42);
    expect(fs.existsSync(kept)).toBe(false);
  });

  test("deleted when fn throws", () => {
    let kept = "";
    expect(() =>
      withTempDir("files-test-", (dir) => {
        kept = dir;
        throw new Error("boom");
      })
    ).toThrow("boom");
    expect(fs.existsSync(kept)).toBe(false);
  });

  test("async: deleted once the promise settles, not before", async () => {
    let kept = "";
    const result = withTempDir("files-test-", async (dir) => {
      kept = dir;
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(fs.existsSync(dir)).toBe(true);
      return "done";
    });
    expect(fs.existsSync(kept)).toBe(true);
    expect(await result).toBe("done");
    expect(fs.existsSync(kept)).toBe(false);

    await expect(
      withTempDir("files-test-", async (dir) => {
        kept = dir;
        throw new Error("async boom");
      })
    ).rejects.toThrow("async boom");
    expect(fs.existsSync(kept)).toBe(false);
  });
});

describe("walkFiles", () => {
  const tree = (dir: string): void => {
    for (const file of ["a.yaml", "b.txt", "x-crds/c.yaml", "x-crds/deep/d.yaml", "sub/e.yaml"]) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), "");
    }
  };
  const rel = (dir: string, files: string[]): string[] =>
    files.map((f) => path.relative(dir, f).split(path.sep).join("/")).sort();

  test("every file, recursively; none for a directory that does not exist", () => {
    withTempDir("files-test-", (dir) => {
      tree(dir);
      expect(rel(dir, walkFiles(dir))).toEqual([
        "a.yaml",
        "b.txt",
        "sub/e.yaml",
        "x-crds/c.yaml",
        "x-crds/deep/d.yaml"
      ]);
      expect(walkFiles(path.join(dir, "missing"))).toEqual([]);
    });
  });

  test("ext, and the directories enter accepts, with their depth", () => {
    withTempDir("files-test-", (dir) => {
      tree(dir);
      expect(rel(dir, walkFiles(dir, { ext: ".yaml" }))).toEqual([
        "a.yaml",
        "sub/e.yaml",
        "x-crds/c.yaml",
        "x-crds/deep/d.yaml"
      ]);
      const notCrds = walkFiles(dir, { ext: ".yaml", enter: (name) => !name.endsWith("-crds") });
      expect(rel(dir, notCrds)).toEqual(["a.yaml", "sub/e.yaml"]);
      const topCrds = walkFiles(dir, {
        enter: (name, depth) => depth === 0 && name.endsWith("-crds")
      });
      expect(rel(dir, topCrds)).toEqual(["a.yaml", "b.txt", "x-crds/c.yaml"]);
    });
  });
});

describe("readYaml, readJson, readYamlObjects", () => {
  test("the content; a syntax error says which file", () => {
    withTempDir("files-test-", (dir) => {
      const yaml = path.join(dir, "a.yaml");
      fs.writeFileSync(yaml, "base: &b { x: 1 }\nmerged:\n  <<: *b\n");
      expect(readYaml(yaml)).toEqual({ base: { x: 1 }, merged: { "<<": { x: 1 } } });
      expect(readYaml(yaml, { merge: true }).merged).toEqual({ x: 1 });
      fs.writeFileSync(yaml, "a: [\n");
      expect(() => readYaml(yaml)).toThrow(new RegExp(`^${yaml}: `));

      const json = path.join(dir, "a.json");
      fs.writeFileSync(json, '{"a": 1}');
      expect(readJson(json)).toEqual({ a: 1 });
      fs.writeFileSync(json, "{");
      expect(() => readJson(json)).toThrow(new RegExp(`^${json}: `));
    });
  });

  test("readYamlObjects: every document, the empty ones skipped", () => {
    withTempDir("files-test-", (dir) => {
      const file = path.join(dir, "m.yaml");
      fs.writeFileSync(file, "kind: A\n---\n---\nkind: B\n");
      expect(readYamlObjects(file)).toEqual([{ kind: "A" }, { kind: "B" }]);
      // a document that is not an object: not a manifest
      fs.writeFileSync(file, "kind: A\n---\n- a list\n---\ntext\n");
      expect(readYamlObjects(file)).toEqual([{ kind: "A" }]);
    });
  });

  test("a syntax error fails, the file named: never half read", () => {
    withTempDir("files-test-", (dir) => {
      const file = path.join(dir, "m.yaml");
      fs.writeFileSync(file, "kind: Secret\nmetadata: {name: a\n  bad: : :\n");
      expect(() => readYamlObjects(file)).toThrow(new RegExp(`^${file}: not valid YAML: `));
    });
    expect(() => parseYamlDocuments("a: 1\n---\nb: [\n", "the CRDs")).toThrow(
      /^the CRDs: not valid YAML: /
    );
    expect(parseYamlDocuments("", "empty")).toEqual([]);
  });
});

describe("util", () => {
  test("errorMessage: an Error or anything thrown", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom");
    expect(errorMessage("text")).toBe("text");
    expect(errorMessage(undefined)).toBe("undefined");
  });

  test("escapeRegExp: the text matched as is", () => {
    const text = "a.b*c+d?e^f$g{h}i(j)k|l[m]n\\o";
    expect(new RegExp(`^${escapeRegExp(text)}$`).test(text)).toBe(true);
    expect(new RegExp(escapeRegExp("a.b")).test("axb")).toBe(false);
  });

  test("mapInBatches: in order, at most `size` at a time", async () => {
    let running = 0;
    let most = 0;
    const results = await mapInBatches([1, 2, 3, 4, 5], 2, async (n) => {
      running++;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5 - n));
      running--;
      return n * 10;
    });
    expect(results).toEqual([10, 20, 30, 40, 50]);
    expect(most).toBe(2);
  });
});

test("isObject, groupOf: a mapping, the API group of an apiVersion", () => {
  expect([{}, { a: 1 }, [], null, "x", 1].map(isObject)).toEqual([
    true,
    true,
    false,
    false,
    false,
    false
  ]);
  expect(["cert-manager.io/v1", "v1", undefined, 3].map(groupOf)).toEqual([
    "cert-manager.io",
    "",
    "",
    ""
  ]);
});

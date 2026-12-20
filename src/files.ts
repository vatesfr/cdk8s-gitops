import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { parse, parseAllDocuments } from "yaml";
import { errorMessage } from "./util";

// Helpers of the files of a project, for the constructs and the tooling: node and yaml only.

export interface WalkOptions {
  // the files whose name ends with it only (".yaml")
  readonly ext?: string;
  // whether to go into the directory `name`, `depth` levels below `dir` (0: in `dir`)
  readonly enter?: (name: string, depth: number) => boolean;
}

// The files of `dir` and its subdirectories, in the order of the file system (none if `dir`
// does not exist)
export function walkFiles(dir: string, options: WalkOptions = {}, depth = 0): string[] {
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return (options.enter?.(entry.name, depth) ?? true)
        ? walkFiles(full, options, depth + 1)
        : [];
    }
    return entry.name.endsWith(options.ext ?? "") ? [full] : [];
  });
}

// `fn` of a new temporary directory (mode 0700), deleted once it returns, or once the promise
// it returns settles
export function withTempDir<T>(prefix: string, fn: (dir: string) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const remove = (): void => fs.rmSync(dir, { recursive: true, force: true });
  let result: T;
  try {
    result = fn(dir);
  } catch (err) {
    remove();
    throw err;
  }
  if (result instanceof Promise) {
    return result.finally(remove) as T;
  }
  remove();
  return result;
}

// The content of a YAML file; a syntax error says which file
export function readYaml(file: string, options: { merge?: boolean } = {}): any {
  const text = fs.readFileSync(file, "utf8");
  try {
    return parse(text, options);
  } catch (err) {
    throw new Error(`${file}: ${errorMessage(err)}`, { cause: err });
  }
}

// The content of a JSON file; a syntax error says which file
export function readJson(file: string): any {
  const text = fs.readFileSync(file, "utf8");
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${file}: ${errorMessage(err)}`, { cause: err });
  }
}

// A Kubernetes object, as the manifests have it (a parsed YAML document, the toJson() of an
// ApiObject): what every object has typed, the rest unknown, to narrow before reading it
export interface KubeObject {
  readonly apiVersion: string;
  readonly kind: string;
  readonly metadata?: {
    readonly name?: string;
    readonly namespace?: string;
    readonly labels?: Readonly<Record<string, string>>;
    readonly annotations?: Readonly<Record<string, string>>;
    readonly [key: string]: unknown;
  };
  readonly [key: string]: unknown;
}

// The documents of a YAML text of several documents, as plain values (the empty ones skipped).
// A syntax error fails, `what` (the file, the source) in its message: parseAllDocuments only
// records it, and its documents would be read half, the checks on them passing.
export function parseYamlDocuments(text: string, what: string): unknown[] {
  const docs = parseAllDocuments(text);
  for (const doc of docs) {
    if (doc.errors.length > 0) {
      throw new Error(`${what}: not valid YAML: ${doc.errors[0].message}`);
    }
  }
  return docs.map((doc) => doc.toJS()).filter(Boolean);
}

// The objects of a YAML file of manifests, of several documents (the empty ones and those that
// are not an object skipped); a syntax error fails
export function readYamlObjects(file: string): KubeObject[] {
  return parseYamlDocuments(fs.readFileSync(file, "utf8"), file).filter(
    (doc): doc is KubeObject => typeof doc === "object" && !Array.isArray(doc)
  );
}

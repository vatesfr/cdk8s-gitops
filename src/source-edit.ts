import * as path from "path";
import { escapeRegExp } from "./util";

// Edits of the TypeScript of a project, as text (`new`, `secrets new`): an entry added to an
// object or an array of `const`, an import added. They skip the strings, the template literals
// and the comments, and fail rather than guess: an object that is not found is an error. Every
// edit of the code of a project goes through them, none through its own regex.

// The index of the last character of the string or the comment starting at `i` of the
// TypeScript source (its length if it does not end), else `i`
function skipStringOrComment(source: string, i: number): number {
  const c = source[i];
  if (c === '"' || c === "'" || c === "`") {
    for (i++; i < source.length && source[i] !== c; i++) {
      if (source[i] === "\\") {
        i++;
      }
    }
    return i;
  }
  if (source.startsWith("//", i)) {
    const end = source.indexOf("\n", i);
    return end < 0 ? source.length : end;
  }
  if (source.startsWith("/*", i)) {
    const end = source.indexOf("*/", i);
    return end < 0 ? source.length : end + 1;
  }
  return i;
}

// The index of the bracket closing the one at `open` ((, [ or {), skipping the strings and
// the comments of the TypeScript source
export function closingBracket(source: string, open: number): number {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    const skipped = skipStringOrComment(source, i);
    if (skipped !== i) {
      i = skipped;
    } else if ("([{".includes(source[i])) {
      depth++;
    } else if (")]}".includes(source[i]) && --depth === 0) {
      return i;
    }
  }
  throw new Error(`unbalanced bracket at ${open}`);
}

// A key at the start of an entry of an object literal: an identifier or a string, then ":"
const OBJECT_KEY = /([A-Za-z_$][\w$]*|"[^"\\]*"|'[^'\\]*')\s*:/y;

// The keys of the object literal whose "{" is at `open`: its own, not the ones of the objects
// of its values
function objectKeys(source: string, open: number): string[] {
  const close = closingBracket(source, open);
  const keys: string[] = [];
  let entryStart = true;
  for (let i = open + 1; i < close; i++) {
    const c = source[i];
    const skipped = skipStringOrComment(source, i);
    // whitespace and comments: an entry may still start after them
    if (/\s/.test(c) || (c === "/" && skipped !== i)) {
      i = skipped;
      continue;
    }
    if (entryStart) {
      OBJECT_KEY.lastIndex = i;
      const key = OBJECT_KEY.exec(source)?.[1];
      if (key !== undefined) {
        keys.push(/^["']/.test(key) ? key.slice(1, -1) : key);
      }
      entryStart = false;
    }
    if (skipped !== i) {
      i = skipped; // a string
    } else if ("([{".includes(c)) {
      i = closingBracket(source, i); // a value: an array, an object, a call
    } else if (c === ",") {
      entryStart = true;
    }
  }
  return keys;
}

// The index of the "{" of the object `name` of `source` (`const <name> ... = {`)
function objectOpen(source: string, name: string): number {
  const match = new RegExp(`\\bconst ${escapeRegExp(name)}\\b[^=]*=\\s*\\{`).exec(source);
  if (!match) {
    throw new Error(`no object ${name}`);
  }
  return match.index + match[0].length - 1;
}

// Whether the object `name` of `source` (`const <name> ... = {`) has the key `key`
export function hasObjectKey(source: string, name: string, key: string): boolean {
  return objectKeys(source, objectOpen(source, name)).includes(key);
}

// `line` (an import) added after the imports at the top of `source` (an import may span
// several lines), unless it is already there
export function addImport(source: string, line: string): string {
  if (source.split("\n").includes(line)) {
    return source;
  }
  // the comments and the imports at the top, one by one: the end of the last import
  const token = /\s*(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/|import\b[^"'`;]*["'][^"']*["'][ \t]*;?)/y;
  let end = 0;
  for (let m = token.exec(source); m; m = token.exec(source)) {
    if (m[0].trimStart().startsWith("import")) {
      end = token.lastIndex;
    }
  }
  return end === 0 ? `${line}\n${source}` : `${source.slice(0, end)}\n${line}${source.slice(end)}`;
}

// The entry `key: value` added first in the object `name` of `source` (`const <name> ... = {`).
// Undefined when the object already has this key (a key of another object does not count).
export function addObjectEntry(
  source: string,
  name: string,
  key: string,
  value: string
): string | undefined {
  const open = objectOpen(source, name);
  if (objectKeys(source, open).includes(key)) {
    return undefined;
  }
  // a trailing comma: the formatter removes it if the entry is the only one
  const entry = `\n  ${key}: ${JSON.stringify(value)},`;
  return source.slice(0, open + 1) + entry + source.slice(open + 1);
}

// `entry` added first in the array `name` of `source` (`const <name> ... = [`), unless it is
// already there (whitespace aside)
export function addArrayEntry(source: string, name: string, entry: string): string {
  const match = new RegExp(`\\bconst ${escapeRegExp(name)}\\b[^=]*=\\s*\\[`).exec(source);
  if (!match) {
    throw new Error(`no array ${name}`);
  }
  const open = match.index + match[0].length - 1;
  const strip = (s: string) => s.replace(/\s+/g, "");
  if (strip(source.slice(open + 1, closingBracket(source, open))).includes(strip(entry))) {
    return source;
  }
  return `${source.slice(0, open + 1)}\n  ${entry},${source.slice(open + 1)}`;
}

// The module path of `file` imported from a file of `fromDir` ("./x", "../config")
export function modulePath(fromDir: string, file: string): string {
  const rel = path
    .relative(fromDir, file)
    .replace(/\.(ts|js)$/, "")
    .split(path.sep)
    .join("/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

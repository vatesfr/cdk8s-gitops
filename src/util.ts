import { parseArgs, ParseArgsOptionsConfig } from "util";

// Helpers of every module, constructs and tooling: node only.

// The message of what a `catch` got: an Error, or anything thrown
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// A mapping of YAML or JSON (an object, not an array nor null), its keys readable
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The API group of an apiVersion ("cert-manager.io/v1" -> "cert-manager.io", "v1" -> "", the
// core group); "" for anything that is not a string
export function groupOf(apiVersion: unknown): string {
  return typeof apiVersion === "string" && apiVersion.includes("/") ? apiVersion.split("/")[0] : "";
}

// The name of an app, a namespace, an environment: kebab-case
export const KEBAB = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

// `text` matched as is in a RegExp: its special characters escaped
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// `fn` of each item, `size` at a time (the requests to a registry: a few registries, a few
// dozen images), in the order of `items`
export async function mapInBatches<T, R>(
  items: readonly T[],
  size: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += size) {
    results.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  }
  return results;
}

// A command run with arguments it does not take (an unknown option, a missing value, a missing
// or extra argument): exit 2, not 1 as a failed command
export class UsageError extends Error {}

export interface CommandArgs {
  readonly values: Readonly<Record<string, string | boolean | (string | boolean)[] | undefined>>;
  readonly positionals: string[];
}

// `args` parsed against `options` (parseArgs of node, strict), with `min` to `max` positional
// arguments: a UsageError otherwise
export function parseCommandArgs(
  args: readonly string[],
  options: ParseArgsOptionsConfig,
  [min, max]: readonly [number, number] = [0, 0]
): CommandArgs {
  let parsed: CommandArgs;
  try {
    parsed = parseArgs({ args: [...args], options, strict: true, allowPositionals: true });
  } catch (err) {
    throw parseArgsError(err);
  }
  const { positionals } = parsed;
  if (positionals.length < min) {
    throw new UsageError("missing argument");
  }
  if (positionals.length > max) {
    throw new UsageError(`unexpected argument "${positionals[max]}"`);
  }
  return parsed;
}

// The error of parseArgs (an Error with its code), shorter: the option its message quotes
function parseArgsError(err: unknown): unknown {
  const code = (err as { code?: string }).code;
  if (!code?.startsWith("ERR_PARSE_ARGS_")) {
    return err;
  }
  const message = errorMessage(err);
  const option = /'(-[^' ]*)/.exec(message)?.[1];
  if (option !== undefined && code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
    return new UsageError(`unknown argument "${option}"`);
  }
  if (option !== undefined && code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") {
    return new UsageError(
      message.includes("does not take")
        ? `${option} takes no value`
        : `${option}: a value is needed`
    );
  }
  return new UsageError(message);
}

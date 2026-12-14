// Helpers of every module, constructs and tooling: node only.

// The message of what a `catch` got: an Error, or anything thrown
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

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

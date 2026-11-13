import * as fs from "fs";
import * as path from "path";

// The Renovate preset of this package (renovate-preset.json, published with it), extended by
// the renovate.json of a project at the tag of a version:
//   "extends": ["local>vates/cdk8s-gitops:renovate-preset#v0.9.0"]
// Renovate reads it from the git repository of the package; the checks read the installed
// copy, the same file when the tag is the installed version.
export const RENOVATE_PRESET_FILE = path.join(__dirname, "..", "renovate-preset.json");

// The version of the installed package
export function packageVersion(): string {
  return JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")).version;
}

// The reference to the preset in `extends` of `renovate`, and its tag (without the v), if any
export function presetReference(renovate: unknown): { ref: string; version?: string } | undefined {
  const extendsList = (renovate as { extends?: unknown }).extends;
  const ref = (Array.isArray(extendsList) ? extendsList : []).find(
    (e): e is string => typeof e === "string" && /\/cdk8s-gitops:renovate-preset\b/.test(e)
  );
  if (ref === undefined) {
    return undefined;
  }
  return { ref, version: /#v?(\S+)$/.exec(ref)?.[1] };
}

// `renovate` with the custom managers of `preset` first, as Renovate merges them
export function withPreset(renovate: unknown, preset: unknown): unknown {
  const managers = (config: unknown) =>
    (config as { customManagers?: unknown[] }).customManagers ?? [];
  return {
    ...(renovate as object),
    customManagers: [...managers(preset), ...managers(renovate)]
  };
}

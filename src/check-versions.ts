import * as fs from "fs";
import * as path from "path";
import { kubeMinorVersion, loadChartsYaml } from "./charts-yaml";
import { ProjectConfig, projectPath } from "./config";
import { readJson } from "./files";
import {
  packageVersion,
  presetReference,
  RENOVATE_PRESET_FILE,
  withPreset
} from "./renovate-preset";

// A custom manager of renovate.json (only the fields read here)
interface CustomManager {
  readonly managerFilePatterns?: string[];
  readonly fileMatch?: string[];
  readonly matchStrings?: string[];
  readonly depNameTemplate?: string;
  readonly packageNameTemplate?: string;
  readonly datasourceTemplate?: string;
}

// Whether a pattern of managerFilePatterns (an exact path, or a regex between slashes) or of
// fileMatch (a regex, the former syntax) matches `file`, relative to the repository
function matchesFile(manager: CustomManager, file: string): boolean {
  const regex = (source: string) => new RegExp(source).test(file);
  return (
    (manager.managerFilePatterns ?? []).some((p) =>
      p.length > 1 && p.startsWith("/") && p.endsWith("/") ? regex(p.slice(1, -1)) : p === file
    ) || (manager.fileMatch ?? []).some(regex)
  );
}

// The errors of the versions of `content` (the file of the versions set in code, `file`
// relative to the repository) against `renovate` (renovate.json): every `export const` must
// be in a match of a custom manager of this file, with a package, a version and a datasource.
// A constant without it would silently stay on its version forever.
export function untrackedVersions(content: string, renovate: unknown, file: string): string[] {
  const managers = ((renovate as { customManagers?: CustomManager[] }).customManagers ?? []).filter(
    (m) => matchesFile(m, file)
  );
  if (managers.length === 0) {
    return [`no custom manager of renovate.json reads ${file}`];
  }

  const errors: string[] = [];
  const tracked = new Set<string>();
  for (const manager of managers) {
    for (const source of manager.matchStrings ?? []) {
      for (const match of content.matchAll(new RegExp(source, "g"))) {
        const constant = /export const (\w+)/.exec(match[0])?.[1];
        if (constant === undefined) {
          continue;
        }
        tracked.add(constant);
        const groups = match.groups ?? {};
        const missing = [
          ["currentValue", groups.currentValue],
          ["depName", groups.depName ?? groups.packageName ?? manager.depNameTemplate],
          ["datasource", groups.datasource ?? manager.datasourceTemplate]
        ].filter(([, value]) => !value);
        if (missing.length > 0) {
          errors.push(`${constant}: Renovate reads no ${missing.map(([name]) => name).join(", ")}`);
        }
      }
    }
  }
  for (const [, constant] of content.matchAll(/^export const (\w+)/gm)) {
    if (!tracked.has(constant)) {
      errors.push(`${constant}: not updated by Renovate (no \`renovate:\` comment above it?)`);
    }
  }
  return errors;
}

// The version of kubectl in mise.toml (the `kubectl = "..."` line of [tools]), if any
export function miseKubectlVersion(content: string): string | undefined {
  return /^kubectl\s*=\s*"([^"]+)"/m.exec(content)?.[1];
}

// The errors of the versions of the project:
// - renovateFile: the preset of cdk8s-gitops it extends (if it does) is at the installed
//   version, whose custom managers are the ones checked;
// - versionsFile (if it exists): every version is updated by Renovate (renovateFile);
// - miseFile (if it pins kubectl): kubectl targets the minor of k8sApiVersion (charts.yaml),
//   the single source of the Kubernetes version of the cluster (types, Helm, kubeconform).
export function checkVersions(config: ProjectConfig): string[] {
  const errors: string[] = [];
  const at = (file: string) => projectPath(config, file);

  let renovate: unknown = undefined;
  if (fs.existsSync(at(config.renovateFile))) {
    renovate = readJson(at(config.renovateFile));
    const preset = presetReference(renovate);
    if (preset !== undefined) {
      const installed = packageVersion();
      if (preset.version !== installed) {
        errors.push(
          `${config.renovateFile}: extends ${preset.ref}, the installed @vates/cdk8s-gitops ` +
            `is ${installed}: #v${installed}`
        );
      }
      renovate = withPreset(renovate, readJson(RENOVATE_PRESET_FILE));
    }
  }

  if (fs.existsSync(at(config.versionsFile))) {
    if (renovate === undefined) {
      errors.push(`${config.versionsFile}: ${config.renovateFile} not found`);
    } else {
      // the path Renovate sees: relative to the repository, where renovate.json is
      const file = path
        .relative(
          path.dirname(path.resolve(at(config.renovateFile))),
          path.resolve(at(config.versionsFile))
        )
        .split(path.sep)
        .join("/");
      const content = fs.readFileSync(at(config.versionsFile), "utf8");
      errors.push(...untrackedVersions(content, renovate, file).map((e) => `${file}: ${e}`));
    }
  }

  if (fs.existsSync(at(config.miseFile))) {
    const kubectl = miseKubectlVersion(fs.readFileSync(at(config.miseFile), "utf8"));
    if (kubectl !== undefined) {
      const cluster = kubeMinorVersion(loadChartsYaml(at(config.chartsFile)).k8sApiVersion);
      const minor = /^v?(\d+\.\d+)/.exec(kubectl)?.[1];
      if (minor !== cluster) {
        errors.push(
          `${config.miseFile}: kubectl ${kubectl} does not target the minor of k8sApiVersion ` +
            `(${config.chartsFile}): ${cluster}`
        );
      }
    }
  }
  return errors;
}

import * as fs from "fs";
import { initFiles } from "../src/init";
import {
  packageVersion,
  presetReference,
  RENOVATE_PRESET_FILE,
  withPreset
} from "../src/renovate-preset";

interface Manager {
  managerFilePatterns: string[];
  matchStrings: string[];
  matchStringsStrategy?: "any" | "recursive";
  depTypeTemplate?: string;
}

const preset = JSON.parse(fs.readFileSync(RENOVATE_PRESET_FILE, "utf8"));
const managers: Manager[] = preset.customManagers;

// What a regex manager extracts from `content` (Renovate: every match of every matchString,
// or, recursive, each matchString applied to the matches of the previous one)
function extract(manager: Manager, content: string): Record<string, string>[] {
  const all = (source: string, text: string) => [...text.matchAll(new RegExp(source, "g"))];
  if (manager.matchStringsStrategy === "recursive") {
    let texts = [content];
    for (const source of manager.matchStrings.slice(0, -1)) {
      texts = texts.flatMap((t) => all(source, t).map((m) => m[0]));
    }
    const last = manager.matchStrings[manager.matchStrings.length - 1];
    return texts.flatMap((t) => all(last, t).map((m) => ({ ...m.groups })));
  }
  return manager.matchStrings.flatMap((s) => all(s, content).map((m) => ({ ...m.groups })));
}

// every section of charts.yaml, as the formatter of charts.yaml writes it
const CHARTS = `k8sApiVersion: 1.36.0
helmCharts:
  - repo: oci://quay.io/jetstack/charts
    name: cert-manager
    revision: v1.21.2
  - repo: https://helm.cilium.io
    name: cilium
    revision: 1.19.4
gitRepositories:
  - url: https://github.com/alam00000/bentopdf
    revision: v2.8.11
    charts:
      chart: bentopdf
crdImports:
  - name: flux
    url: https://github.com/fluxcd/flux2/releases/download/v2.9.0/install.yaml
capiComponents:
  - name: capi
    url: https://github.com/kubernetes-sigs/cluster-api/releases/download/v1.14.4/core-components.yaml
manifests:
  - name: gateway-api
    url: https://github.com/kubernetes-sigs/gateway-api/releases/download/v1.4.1/standard-install.yaml
dashboards:
  - name: victoriametrics
    url: https://raw.githubusercontent.com/VictoriaMetrics/VictoriaMetrics/v1.130.0/dashboards/victoriametrics.json
  - name: node-exporter-full
    url: https://raw.githubusercontent.com/rfmoz/grafana-dashboards/0123456789abcdef0123456789abcdef01234567/prometheus/node-exporter-full.json
rules:
  - name: vmsingle
    url: https://raw.githubusercontent.com/VictoriaMetrics/VictoriaMetrics/v1.130.0/deployment/docker/rules/alerts.yml
`;

test("each source of charts.yaml is read by one manager of its section", () => {
  const found = managers
    .filter((m) => m.managerFilePatterns.includes("cdk8s/charts.yaml"))
    .flatMap((m) =>
      extract(m, CHARTS).map(
        (g) => `${m.depTypeTemplate} ${g.depName} ${g.currentValue ?? g.currentDigest}`
      )
    );
  expect(found.sort()).toEqual(
    [
      "helmCharts cert-manager v1.21.2",
      "helmCharts cilium 1.19.4",
      "gitRepositories alam00000/bentopdf v2.8.11",
      "capiComponents kubernetes-sigs/cluster-api v1.14.4",
      "manifests gateway-api v1.4.1",
      "dashboards VictoriaMetrics/VictoriaMetrics v1.130.0",
      "dashboards rfmoz/grafana-dashboards 0123456789abcdef0123456789abcdef01234567",
      "rules VictoriaMetrics/VictoriaMetrics v1.130.0"
    ].sort()
  );
});

// a currentValue (the branch to follow) fails the lookup on a repository without this branch:
// without it, git-refs follows HEAD, the default branch (master, main...)
test("a dashboard pinned to a commit follows the default branch", () => {
  const manager = managers.find(
    (m) =>
      m.depTypeTemplate === "dashboards" && m.matchStrings.some((s) => s.includes("currentDigest"))
  ) as Manager & Record<string, unknown>;
  expect(manager).toMatchObject({ datasourceTemplate: "git-refs" });
  expect(manager).not.toHaveProperty("currentValueTemplate");
});

test("the versions of versions.ts", () => {
  const manager = managers.find((m) => m.managerFilePatterns.includes("cdk8s/src/versions.ts"))!;
  const content = `// renovate: datasource=github-releases depName=siderolabs/talos versioning=semver
export const TALOS_VERSION = "v1.14.5";
`;
  expect(extract(manager, content)).toEqual([
    {
      datasource: "github-releases",
      depName: "siderolabs/talos",
      versioning: "semver",
      currentValue: "v1.14.5"
    }
  ]);
});

test("the preset itself, in renovate.json, at the version of the package", () => {
  const manager = managers.find((m) => m.managerFilePatterns.includes("renovate.json"))!;
  const renovate = {
    extends: ["config:recommended", "github>vatesfr/cdk8s-gitops:renovate-preset#v0.9.0"]
  };
  expect(extract(manager, JSON.stringify(renovate, null, 2))).toEqual([{ currentValue: "0.9.0" }]);
  expect(presetReference(renovate)).toEqual({
    ref: "github>vatesfr/cdk8s-gitops:renovate-preset#v0.9.0",
    version: "0.9.0"
  });
  // a copy of the repository elsewhere (local>: on the platform of Renovate)
  expect(
    presetReference({ extends: ["local>org/cdk8s-gitops:renovate-preset#v0.9.0"] })?.version
  ).toBe("0.9.0");
  expect(presetReference({ extends: ["config:recommended"] })).toBeUndefined();
});

test("withPreset: the managers of the preset first", () => {
  expect(withPreset({ extends: ["x"], customManagers: ["mine"] }, preset)).toEqual({
    extends: ["x"],
    customManagers: [...preset.customManagers, "mine"]
  });
});

test("the preset is published with the package", () => {
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  expect(pkg.files).toContain("renovate-preset.json");
  expect(packageVersion()).toBe(pkg.version);
});

// the built-in manager of the presets would bump the tag alone, without the package
test("the tag of the preset is bumped by its custom manager only", () => {
  const rule = preset.packageRules.find((r: { matchManagers?: string[] }) =>
    r.matchManagers?.includes("renovate-config")
  );
  expect(rule).toMatchObject({ matchPackageNames: ["vatesfr/cdk8s-gitops"], enabled: false });
});

// minimumReleaseAge: what has no release date would be held forever. This package too: a
// compromised release of it would run in the CI of every project
test("a release is proposed once 3 days old, this package too", () => {
  expect(preset.minimumReleaseAge).toBe("3 days");
  expect(preset.minimumReleaseAgeBehaviour).toBe("timestamp-optional");
  expect(
    preset.packageRules.filter((r: { minimumReleaseAge?: unknown }) => "minimumReleaseAge" in r)
  ).toEqual([]);
});

// a post-upgrade command not allowed fails the pull request (Renovate: allowedCommands)
test("every post-upgrade command of the preset is allowed by the workflows of init", () => {
  const commands: string[] = preset.packageRules.flatMap(
    (r: { postUpgradeTasks?: { commands: string[] } }) => r.postUpgradeTasks?.commands ?? []
  );
  expect(commands).toContain("mise run upgrade");
  for (const platform of ["gitea", "github"] as const) {
    const files = initFiles({
      name: "cluster",
      gitUrl:
        platform === "gitea"
          ? "https://git.example.com/org/cluster.git"
          : "https://github.com/org/cluster.git",
      clusters: ["prod"],
      k8sVersion: "1.37.3",
      ageRecipients: [],
      mise: true,
      ci: true,
      platform,
      renovate: true,
      sops: false,
      hooks: false,
      vscode: false,
      giteaUrl: platform === "gitea" ? "https://git.example.com" : undefined,
      bot: "renovate-bot",
      botEmail: "renovate@example.com"
    });
    const workflow = [...files].find(([f]) => /workflows\/renovate\.ya?ml$/.test(f))![1];
    const allowed: string[] = JSON.parse(/RENOVATE_ALLOWED_COMMANDS: '([^']+)'/.exec(workflow)![1]);
    for (const command of commands) {
      expect([platform, command, allowed.some((a) => new RegExp(a).test(command))]).toEqual([
        platform,
        command,
        true
      ]);
    }
  }
});

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { checkVersions, miseKubectlVersion, untrackedVersions } from "../src/check-versions";
import { DEFAULT_CONFIG } from "../src/config";
import { packageVersion } from "../src/renovate-preset";

// the custom manager of the internal-it-kubernetes repositories
const MANAGER = {
  customType: "regex",
  managerFilePatterns: ["cdk8s/src/versions.ts"],
  matchStrings: [
    "// renovate: datasource=(?<datasource>\\S+) depName=(?<depName>\\S+)\\n" +
      'export const \\w+ = "(?<currentValue>[^"]+)"'
  ]
};
const RENOVATE = { customManagers: [MANAGER] };

const VERSIONS = `// renovate: datasource=docker depName=renovate/renovate
export const RENOVATE_VERSION = "44.235.2";

// renovate: datasource=github-releases depName=siderolabs/talos
export const TALOS_VERSION = "v1.14.5";
`;

describe("untrackedVersions", () => {
  test("every constant read by the manager of the file: no error", () => {
    expect(untrackedVersions(VERSIONS, RENOVATE, "cdk8s/src/versions.ts")).toEqual([]);
  });

  test("a constant without its renovate: comment", () => {
    const content = `${VERSIONS}\nexport const FORGOTTEN = "1.0.0";\n`;
    expect(untrackedVersions(content, RENOVATE, "cdk8s/src/versions.ts")).toEqual([
      "FORGOTTEN: not updated by Renovate (no `renovate:` comment above it?)"
    ]);
  });

  test("no manager of the file (the file moved)", () => {
    expect(untrackedVersions(VERSIONS, RENOVATE, "src/versions.ts")).toEqual([
      "no custom manager of renovate.json reads src/versions.ts"
    ]);
  });

  test("a pattern as a regex, and fileMatch (the former syntax)", () => {
    for (const manager of [
      { ...MANAGER, managerFilePatterns: ["/(^|/)versions\\.ts$/"] },
      { ...MANAGER, managerFilePatterns: undefined, fileMatch: ["versions\\.ts$"] }
    ]) {
      expect(
        untrackedVersions(VERSIONS, { customManagers: [manager] }, "cdk8s/src/versions.ts")
      ).toEqual([]);
    }
  });

  test("a match without a datasource, unless the manager has a template", () => {
    const matchStrings = [
      'depName=(?<depName>\\S+)\\nexport const \\w+ = "(?<currentValue>[^"]+)"'
    ];
    const manager = { ...MANAGER, matchStrings };
    expect(
      untrackedVersions(VERSIONS, { customManagers: [manager] }, "cdk8s/src/versions.ts")
    ).toEqual([
      "RENOVATE_VERSION: Renovate reads no datasource",
      "TALOS_VERSION: Renovate reads no datasource"
    ]);
    const templated = { ...manager, datasourceTemplate: "docker" };
    expect(
      untrackedVersions(VERSIONS, { customManagers: [templated] }, "cdk8s/src/versions.ts")
    ).toEqual([]);
  });
});

test("miseKubectlVersion", () => {
  expect(miseKubectlVersion('[tools]\nnode = "24"\nkubectl = "1.36.6" # the cluster\n')).toBe(
    "1.36.6"
  );
  expect(miseKubectlVersion('[tools]\nnode = "24"\n')).toBeUndefined();
});

describe("checkVersions", () => {
  // a repository with the project in cdk8s/
  function project(files: Record<string, string>) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-versions-test-"));
    for (const [file, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), content);
    }
    const at = (file: string) => path.join(dir, file);
    return {
      ...DEFAULT_CONFIG,
      chartsFile: at("cdk8s/charts.yaml"),
      versionsFile: at("cdk8s/src/versions.ts"),
      renovateFile: at("renovate.json"),
      miseFile: at("mise.toml")
    };
  }
  const BASE = {
    "cdk8s/charts.yaml": "k8sApiVersion: 1.36.0\n",
    "cdk8s/src/versions.ts": VERSIONS,
    "renovate.json": JSON.stringify(RENOVATE),
    "mise.toml": '[tools]\nkubectl = "1.36.6"\n'
  };

  test("a project in order: the path of the versions is relative to renovate.json", () => {
    expect(checkVersions(project(BASE))).toEqual([]);
  });

  test("kubectl of another minor", () => {
    const config = project({ ...BASE, "mise.toml": '[tools]\nkubectl = "1.37.2"\n' });
    expect(checkVersions(config)).toEqual([
      `${config.miseFile}: kubectl 1.37.2 does not target the minor of k8sApiVersion ` +
        `(${config.chartsFile}): 1.36`
    ]);
  });

  test("an untracked version, with the path of the file", () => {
    const config = project({ ...BASE, "cdk8s/src/versions.ts": 'export const X = "1";\n' });
    expect(checkVersions(config)).toEqual([
      "cdk8s/src/versions.ts: X: not updated by Renovate (no `renovate:` comment above it?)"
    ]);
  });

  test("the managers of the preset of cdk8s-gitops, at the installed version", () => {
    const ref = `github>vatesfr/cdk8s-gitops:renovate-preset#v${packageVersion()}`;
    expect(
      checkVersions(project({ ...BASE, "renovate.json": JSON.stringify({ extends: [ref] }) }))
    ).toEqual([]);

    const old = project({
      ...BASE,
      "renovate.json": JSON.stringify({
        extends: ["github>vatesfr/cdk8s-gitops:renovate-preset#v0.1.0"]
      })
    });
    expect(checkVersions(old)).toEqual([
      `${old.renovateFile}: extends github>vatesfr/cdk8s-gitops:renovate-preset#v0.1.0, ` +
        `the installed @vates/cdk8s-gitops is ${packageVersion()}: #v${packageVersion()}`
    ]);
  });

  test("no versions file nor kubectl in mise.toml: nothing to check", () => {
    const config = project({ "cdk8s/charts.yaml": "{}\n", "mise.toml": '[tools]\nnode = "24"\n' });
    expect(checkVersions(config)).toEqual([]);
  });
});

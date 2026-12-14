import * as fs from "fs";
import * as path from "path";
import { DEFAULT_CONFIG, loadConfig, projectPath } from "../src/config";
import { tmpDir } from "./helpers";

function project(packageJson?: object): string {
  const dir = tmpDir("config-test-");
  if (packageJson) {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(packageJson));
  }
  return dir;
}

describe("loadConfig", () => {
  test("the defaults without package.json or without the field, its directory as root", () => {
    const dir = project();
    expect(loadConfig(dir)).toEqual({ ...DEFAULT_CONFIG, root: dir });
    const named = project({ name: "x" });
    expect(loadConfig(named)).toEqual({ ...DEFAULT_CONFIG, root: named });
    expect(DEFAULT_CONFIG.root).toBe(".");
  });

  test("the field of package.json overrides the defaults, not the root", () => {
    const dir = project({ "cdk8s-gitops": { distDir: "../dist" } });
    expect(loadConfig(dir)).toEqual({ ...DEFAULT_CONFIG, root: dir, distDir: "../dist" });
    expect(() => loadConfig(project({ "cdk8s-gitops": { root: "/" } }))).toThrow(
      /unknown key "cdk8s-gitops.root"/
    );
  });

  test("an unknown key fails", () => {
    expect(() => loadConfig(project({ "cdk8s-gitops": { distdir: "../dist" } }))).toThrow(
      /unknown key "cdk8s-gitops.distdir"/
    );
  });
});

test("projectPath: a path of the project from the working directory, an absolute one as is", () => {
  expect(projectPath(DEFAULT_CONFIG, "../cdk8s-dist")).toBe("../cdk8s-dist");
  const config = { ...DEFAULT_CONFIG, root: "/repo/cdk8s" };
  expect(projectPath(config, "../cdk8s-dist")).toBe("/repo/cdk8s-dist");
  expect(projectPath(config, "/elsewhere/charts.yaml")).toBe("/elsewhere/charts.yaml");
});

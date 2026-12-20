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

  test("the paths without their trailing slashes, an empty one fails, the commands as written", () => {
    const dir = project({
      "cdk8s-gitops": {
        distDir: "../dist/",
        crdSourceDir: ["../dist/prod//", "../other"],
        synthCommand: "npm run synth/"
      }
    });
    expect(loadConfig(dir)).toMatchObject({
      distDir: "../dist",
      crdSourceDir: ["../dist/prod", "../other"],
      synthCommand: "npm run synth/"
    });
    expect(() => loadConfig(project({ "cdk8s-gitops": { vendorDir: "" } }))).toThrow(
      /"cdk8s-gitops.vendorDir" is empty/
    );
  });

  test("an unknown key fails", () => {
    expect(() => loadConfig(project({ "cdk8s-gitops": { distdir: "../dist" } }))).toThrow(
      /unknown key "cdk8s-gitops.distdir"/
    );
    expect(() => loadConfig(project({ "cdk8s-gitops": { toString: "x" } }))).toThrow(
      /unknown key "cdk8s-gitops.toString"/
    );
  });

  test.each([
    [{ crdSourceDir: 3 }, '"cdk8s-gitops.crdSourceDir" is not a string or an array of strings'],
    [{ crdSourceDir: ["a", 1] }, "crdSourceDir"],
    [{ distDir: null }, '"cdk8s-gitops.distDir" is not a string'],
    [{ appRegistrations: [{ file: "a", array: "B" }] }, "an array of { file, array, entry }"],
    [{ appRegistrations: {} }, "appRegistrations"],
    [{ ciSteps: ["lint", { name: "x", run: 1 }] }, "is not an array of commands"],
    [{ ciSteps: [{ name: "x", run: "y", when: "z" }] }, "ciSteps"]
  ])("%j: a value of another type fails", (overrides, message) => {
    expect(() => loadConfig(project({ "cdk8s-gitops": overrides }))).toThrow(message);
  });

  test("the overrides of the right types are taken", () => {
    const overrides = {
      crdSourceDir: ["../cdk8s-dist/a", "../cdk8s-dist/b"],
      appRegistrations: [{ file: "src/main.ts", array: "APPS", entry: "{{name}}" }],
      ciSteps: ["check-vendor", { name: "test", run: "npm test" }]
    };
    const dir = project({ "cdk8s-gitops": overrides });
    expect(loadConfig(dir)).toEqual({ ...DEFAULT_CONFIG, ...overrides, root: dir });
  });

  test("a field that is not an object fails", () => {
    expect(() => loadConfig(project({ "cdk8s-gitops": ["distDir"] }))).toThrow(
      /"cdk8s-gitops" is not an object/
    );
  });
});

test("projectPath: a path of the project from the working directory, an absolute one as is", () => {
  expect(projectPath(DEFAULT_CONFIG, "../cdk8s-dist")).toBe("../cdk8s-dist");
  const config = { ...DEFAULT_CONFIG, root: "/repo/cdk8s" };
  expect(projectPath(config, "../cdk8s-dist")).toBe("/repo/cdk8s-dist");
  expect(projectPath(config, "/elsewhere/charts.yaml")).toBe("/elsewhere/charts.yaml");
});

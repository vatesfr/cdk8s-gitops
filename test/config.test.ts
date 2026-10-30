import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { DEFAULT_CONFIG, loadConfig } from "../src/config";

function project(packageJson?: object): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "config-test-"));
  if (packageJson) {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(packageJson));
  }
  return dir;
}

describe("loadConfig", () => {
  test("the defaults without package.json or without the field", () => {
    expect(loadConfig(project())).toEqual(DEFAULT_CONFIG);
    expect(loadConfig(project({ name: "x" }))).toEqual(DEFAULT_CONFIG);
  });

  test("the field of package.json overrides the defaults", () => {
    const config = loadConfig(project({ "cdk8s-gitops": { distDir: "../dist" } }));
    expect(config).toEqual({ ...DEFAULT_CONFIG, distDir: "../dist" });
  });

  test("an unknown key fails", () => {
    expect(() => loadConfig(project({ "cdk8s-gitops": { distdir: "../dist" } }))).toThrow(
      /unknown key "cdk8s-gitops.distdir"/
    );
  });
});

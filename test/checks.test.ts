import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { kubeconformArgs } from "../src/checks";
import { DEFAULT_CONFIG } from "../src/config";

test("kubeconform: the Kubernetes version of charts.yaml, the CRDs-catalog, distDir", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "checks-test-"));
  fs.writeFileSync(path.join(dir, "charts.yaml"), "k8sApiVersion: v1.37.0\n");
  const args = kubeconformArgs({ ...DEFAULT_CONFIG, chartsFile: path.join(dir, "charts.yaml") });
  expect(
    args.slice(args.indexOf("-kubernetes-version"), args.indexOf("-kubernetes-version") + 2)
  ).toEqual(["-kubernetes-version", "1.37.0"]);
  expect(args.join(" ")).toContain("datreeio/CRDs-catalog");
  expect(args[args.length - 1]).toBe(DEFAULT_CONFIG.distDir);
});

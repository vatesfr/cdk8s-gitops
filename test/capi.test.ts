import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { gunzipSync } from "zlib";
import { Chart, Testing } from "cdk8s";
import {
  CAPI_COMPRESS_ABOVE,
  CAPI_COMPRESSED_ANNOTATION,
  CAPI_VERSION_LABEL,
  CapiComponents
} from "../src/capi";

const METADATA = "apiVersion: clusterctl.cluster.x-k8s.io/v1alpha3\nkind: Metadata\n";

function synth(components: string, version = "v1.1.0-rc7") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "capi-test-"));
  fs.writeFileSync(path.join(dir, "vates.yaml"), components);
  fs.writeFileSync(path.join(dir, "vates.metadata.yaml"), METADATA);
  const chart = new Chart(Testing.app(), "test");
  const c = new CapiComponents(chart, "vates", {
    name: "vates-components",
    namespace: "caipv-system",
    version,
    componentsFile: path.join(dir, "vates.yaml"),
    metadataFile: path.join(dir, "vates.metadata.yaml"),
    selector: { "example.com/capi-components": "vates" }
  });
  return { fetchConfig: c.fetchConfig, configMap: Testing.synth(chart)[0] };
}

describe("CapiComponents", () => {
  test("the ConfigMap of the fetchConfig of the provider: its version, metadata, components", () => {
    const { fetchConfig, configMap } = synth("kind: Deployment\n");
    expect(fetchConfig).toEqual({
      selector: { matchLabels: { "example.com/capi-components": "vates" } }
    });
    expect(configMap.metadata).toEqual({
      name: "vates-components",
      namespace: "caipv-system",
      labels: { "example.com/capi-components": "vates", [CAPI_VERSION_LABEL]: "v1.1.0-rc7" }
    });
    expect(configMap.data).toEqual({ metadata: METADATA, components: "kind: Deployment\n" });
    expect(configMap.binaryData).toBeUndefined();
  });

  // a label value has no "+": the operator reads "_" as "+"
  test("the build metadata of a version", () => {
    expect(synth("x", "v1.0.0+abc").configMap.metadata.labels[CAPI_VERSION_LABEL]).toBe(
      "v1.0.0_abc"
    );
  });

  // the core of Cluster API: more than a ConfigMap holds
  test("large components compressed, the same bytes at each synth", () => {
    const large = "# a CRD\n".repeat(CAPI_COMPRESS_ABOVE / 8 + 1);
    const { configMap } = synth(large);
    expect(configMap.metadata.annotations).toEqual({ [CAPI_COMPRESSED_ANNOTATION]: "true" });
    expect(configMap.data).toEqual({ metadata: METADATA });
    const compressed = Buffer.from(configMap.binaryData.components, "base64");
    expect(gunzipSync(compressed).toString("utf8")).toBe(large);
    expect(compressed.length).toBeLessThan(CAPI_COMPRESS_ABOVE);
    expect(synth(large).configMap.binaryData).toEqual(configMap.binaryData);
  });
});

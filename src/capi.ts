import * as fs from "fs";
import { gzipSync } from "zlib";
import { ApiObject } from "cdk8s";
import { Construct } from "constructs";
import { imageLockOf, pinImagesInText } from "./image-lock";

// The components of a Cluster API provider for cluster-api-operator, from the files `vendor`
// downloaded (capiComponents of charts.yaml, the constants <NAME>_COMPONENTS and
// <NAME>_METADATA): what the operator installs is what git has. Without it, the operator
// downloads them from the release at each install or upgrade (fetchConfig.url, or its
// defaults), a file the review of the vendored one did not see.
// The ConfigMap of its fetchConfig.selector (the format of cluster-api-operator: the version
// in a label, the keys metadata and components, compressed when large). The images of the
// components pinned by the lock of the app, if it has one (src/image-lock.ts).

// Labels and annotation of cluster-api-operator
export const CAPI_VERSION_LABEL = "provider.cluster.x-k8s.io/version";
export const CAPI_COMPRESSED_ANNOTATION = "provider.cluster.x-k8s.io/compressed";
// A ConfigMap holds 1 MiB at most: the components of the core of Cluster API exceed it (CRDs).
// Above this size, compressed (gzip, binaryData), as the operator does itself
export const CAPI_COMPRESS_ABOVE = 512 * 1024;

export interface CapiComponentsProps {
  // the name of the ConfigMap, in the namespace of the provider
  readonly name: string;
  readonly namespace: string;
  // the version of the components (the release of their URL): the version of the provider
  readonly version: string;
  // the vendored files: <NAME>_COMPONENTS and <NAME>_METADATA of the vendor config module
  readonly componentsFile: string;
  readonly metadataFile: string;
  // the labels the fetchConfig.selector of the provider matches (one ConfigMap per provider)
  readonly selector: Record<string, string>;
}

export class CapiComponents extends Construct {
  // the fetchConfig of the provider: this ConfigMap, nothing downloaded
  public readonly fetchConfig: {
    readonly selector: { readonly matchLabels: Readonly<Record<string, string>> };
  };
  public readonly configMap: ApiObject;

  constructor(scope: Construct, id: string, props: CapiComponentsProps) {
    super(scope, id);
    // its images pinned by the lock of the app (CustomApp), as those of the other objects
    const lock = imageLockOf(this);
    const text = fs.readFileSync(props.componentsFile, "utf8");
    const components = Buffer.from(lock ? pinImagesInText(text, lock) : text);
    const metadata = fs.readFileSync(props.metadataFile, "utf8");
    const compress = components.length > CAPI_COMPRESS_ABOVE;

    this.configMap = new ApiObject(this, "configmap", {
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: {
        name: props.name,
        namespace: props.namespace,
        // a label value has no "+" (build metadata): the operator reads "_" as "+"
        labels: { ...props.selector, [CAPI_VERSION_LABEL]: props.version.replace(/\+/g, "_") },
        ...(compress && { annotations: { [CAPI_COMPRESSED_ANNOTATION]: "true" } })
      },
      data: {
        metadata,
        ...(!compress && { components: components.toString("utf8") })
      },
      // the same bytes at each synth: gzip writes no time nor file name here
      ...(compress && { binaryData: { components: gzipSync(components).toString("base64") } })
    });
    this.fetchConfig = { selector: { matchLabels: { ...props.selector } } };
  }
}

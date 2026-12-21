// The credentials of Xen Orchestra in the Secrets of a cluster (url, token, insecure), as its
// consumers store them. A module of the programs of src/xo/ (run in the cluster by Node from a
// ConfigMap, the files of this directory side by side): only the modules of Node and of this
// directory.

// How a Secret stores the credentials
//   keys         the keys url, token, insecure (the Secret of the Cluster API provider vates)
//   config-yaml  the same fields in the YAML document of the key config.yaml (the cloud
//                controller manager and the CSI driver of Xen Orchestra)
export const XO_TOKEN_SECRET_FORMATS = ["keys", "config-yaml"] as const;
export type XoTokenSecretFormat = (typeof XO_TOKEN_SECRET_FORMATS)[number];

export interface SecretRef {
  readonly namespace: string;
  readonly name: string;
  readonly format: XoTokenSecretFormat;
}

export const secretKey = (ref: { namespace: string; name: string }) =>
  `${ref.namespace}/${ref.name}`;

// The Secrets of SECRETS: `<namespace>/<name>:<format>`, comma separated
export function parseSecretRefs(value: string): SecretRef[] {
  return value
    .split(",")
    .filter((s) => s.trim())
    .map((s) => {
      const m = /^([a-z0-9-]+)\/([a-z0-9.-]+):([a-z-]+)$/.exec(s.trim());
      if (!m || !(XO_TOKEN_SECRET_FORMATS as readonly string[]).includes(m[3])) {
        throw new Error(
          `SECRETS: "${s}", <namespace>/<name>:<format>, format ${XO_TOKEN_SECRET_FORMATS.join(" or ")}`
        );
      }
      return { namespace: m[1], name: m[2], format: m[3] as XoTokenSecretFormat };
    });
}

export interface XoCredentials {
  readonly url: string;
  readonly token: string;
  readonly insecure: boolean;
}

// The top-level `key: value` lines of a YAML document, their quotes removed: the config.yaml of
// the cloud controller manager is flat (url, token, insecure...). Nested keys, comments and
// blank lines are skipped
export function flatYaml(text: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = /^([A-Za-z_][\w-]*):[ \t]*(.*?)[ \t]*$/.exec(line);
    if (m) {
      const raw = m[2].replace(/[ \t]+#.*$/, "");
      fields[m[1]] = /^(["']).*\1$/.test(raw) ? raw.slice(1, -1) : raw;
    }
  }
  return fields;
}

const decode = (value: string) => Buffer.from(value, "base64").toString("utf8");

// The credentials of the data of a Secret (base64 values), as `format` stores them
export function credentialsOf(
  data: Readonly<Record<string, string>>,
  format: XoTokenSecretFormat
): XoCredentials {
  const field = (key: string) => (data[key] === undefined ? undefined : decode(data[key]));
  let fields: Record<string, string | undefined>;
  if (format === "keys") {
    fields = { url: field("url"), token: field("token"), insecure: field("insecure") };
  } else {
    const doc = field("config.yaml");
    if (doc === undefined) {
      throw new Error("no key config.yaml");
    }
    fields = flatYaml(doc);
  }
  const url = fields.url?.trim();
  const token = fields.token?.trim();
  if (!url || !token) {
    throw new Error(
      `no ${!url ? "url" : "token"}${format === "config-yaml" ? " in config.yaml" : ""}`
    );
  }
  return {
    url: url.replace(/\/+$/, ""),
    token,
    insecure: fields.insecure?.trim().toLowerCase() === "true"
  };
}
